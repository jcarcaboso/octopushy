using System.Net;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.Server.Kestrel.Https;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Octopushy.Server;
using Octopushy.Server.Agents;
using Octopushy.Server.Api;
using Octopushy.Server.Auth;
using Octopushy.Server.Changes;
using Octopushy.Server.Data;
using Octopushy.Server.Git;
using Octopushy.Server.Inventory;
using Octopushy.Server.Options;
using Octopushy.Server.Orchestration;
using Octopushy.Server.Store;

// The build runs this program to write the OpenAPI document; it needs no database or background work then.
var generatingDocument = System.Reflection.Assembly.GetEntryAssembly()?.GetName().Name == "GetDocument.Insider";
var builder = WebApplication.CreateBuilder(args);
var settings = builder.Configuration.GetSection(OctopushyOptions.Section).Get<OctopushyOptions>() ?? new OctopushyOptions();
// A relative data directory is relative to the server's content root, not the working directory.
settings.DataDirectory = Path.GetFullPath(settings.DataDirectory, builder.Environment.ContentRootPath);
builder.Services.Configure<OctopushyOptions>(builder.Configuration.GetSection(OctopushyOptions.Section));
builder.Services.PostConfigure<OctopushyOptions>(options => options.DataDirectory = settings.DataDirectory);
if (!generatingDocument)
{
    Directory.CreateDirectory(settings.DataDirectory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
}

builder.Services.AddScoped<RunTransitionLog>();
builder.Services.AddDbContext<OctopushyDb>((services, options) => options
    .UseNpgsql(builder.Configuration.GetConnectionString("Octopushy") ?? throw new InvalidOperationException("Set ConnectionStrings:Octopushy."))
    .UseSnakeCaseNamingConvention()
    .AddInterceptors(services.GetRequiredService<RunTransitionLog>(), new Octopushy.Server.Notifications.NotificationHub(services.GetRequiredService<TimeProvider>(),
        services.GetRequiredService<Octopushy.Server.Notifications.WebhookSignal>()), services.GetRequiredService<SavedWrites>()));
builder.Services.AddSingleton<SavedWrites>();
builder.Services.AddSingleton<Octopushy.Server.Notifications.WebhookSignal>();
builder.Services.AddSingleton<Octopushy.Server.Notifications.WebhookSettingsGate>();
builder.Services.AddSingleton<Octopushy.Server.Notifications.WebhookTransport>(_ => new Octopushy.Server.Notifications.WebhookTransport());
builder.Services.AddSingleton<Octopushy.Server.Notifications.WebhookDelivery>();
builder.Services.AddSingleton<AgentPresence>();

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<KeyEncryptionKey>();
builder.Services.AddSingleton<Envelope>();
builder.Services.AddScoped<VariableStore>();
builder.Services.AddScoped<TofuStateStore>();
builder.Services.AddScoped<Octopushy.Server.Backups.SystemBackups>();
builder.Services.AddSingleton<Octopushy.Server.Backups.BackupGate>();
builder.Services.AddSingleton<Octopushy.Server.Backups.InstallationId>();
builder.Services.AddSingleton<Octopushy.Server.Backups.ScheduledBackups>();
builder.Services.AddSingleton<GitCli>();
builder.Services.AddSingleton<RepositoryMirror>();
builder.Services.AddSingleton<GitNetworkGate>();
builder.Services.AddSingleton<WorkflowsMirrors>();
builder.Services.AddSingleton<RunBundles>();
builder.Services.AddSingleton<RevisionCache>();
builder.Services.AddSingleton<RepositorySync>();
builder.Services.AddSingleton<AgentCertificateAuthority>();
builder.Services.AddSingleton<AgentConnections>();
builder.Services.AddSingleton<WorkerReachability>();
builder.Services.AddSingleton<Octopushy.Server.Uptime.UptimeMonitor>();
builder.Services.AddSingleton<AttemptLogStore>();
builder.Services.AddSingleton<AttemptMasks>();
builder.Services.AddSingleton<ArtifactStore>();
builder.Services.AddSingleton<Octopushy.Server.Images.ImageStore>();
builder.Services.AddSingleton<Octopushy.Server.Icons.BuiltInIcons>();
builder.Services.AddSingleton<Octopushy.Server.Icons.IconDirectory>();
builder.Services.AddSingleton<OrchestratorSignal>();
builder.Services.AddSingleton<RunFactory>();
builder.Services.AddSingleton<RunEngine>();
builder.Services.AddSingleton<EngineHealth>();
builder.Services.AddSingleton<RunHistoryRetention>();
builder.Services.AddScoped<AssignmentBuilder>();
builder.Services.AddScoped<InventoryUpdater>();
builder.Services.AddSingleton<InventoryFaults>();
builder.Services.AddSingleton<Planner>();
builder.Services.AddSingleton<WorkflowCatalog>();
builder.Services.AddSingleton<ChangeService>();
builder.Services.AddSingleton<AgentUpdates>();
if (!generatingDocument)
{
    builder.Services.AddSingleton<ServerOwnership>();
    builder.Services.AddHostedService(services => services.GetRequiredService<ServerOwnership>());
}
if (!generatingDocument && settings.RunBackgroundServices)
{
    builder.Services.AddHostedService(services => services.GetRequiredService<RepositorySync>());
    builder.Services.AddHostedService<Orchestrator>();
    builder.Services.AddHostedService(services => services.GetRequiredService<RunHistoryRetention>());
    builder.Services.AddHostedService<ReachabilityRefresher>();
    builder.Services.AddHostedService<Octopushy.Server.Uptime.UptimeRunner>();
    builder.Services.AddHostedService(services => services.GetRequiredService<Octopushy.Server.Backups.ScheduledBackups>());
    // Only in the process that owns the database: ServerOwnership is acquired before any hosted service starts, and
    // neither the migrate command nor the OpenAPI build starts them.
    builder.Services.AddHostedService(services => services.GetRequiredService<Octopushy.Server.Notifications.WebhookDelivery>());
}

builder.Services.AddScoped<Views>();
builder.Services.AddSingleton<SetupCode>();
builder.Services.AddSingleton<AccountLoginLimiter>();

builder.Services.AddGrpc(options =>
{
    // Assignments carry the repository snapshot, and results carry saved plans.
    // Matches the agent's limits in both directions.
    options.MaxReceiveMessageSize = 64 * 1024 * 1024;
    options.MaxSendMessageSize = 64 * 1024 * 1024;
})
    // Enrollment is open to anyone who reaches the agent port, and takes a token and a certificate request: a few kilobytes.
    .AddServiceOptions<EnrollmentService>(options => options.MaxReceiveMessageSize = 64 * 1024);

var dataProtection = builder.Services.AddDataProtection().SetApplicationName("octopushy");
var keyRing = Path.Combine(settings.DataDirectory, "data-protection");
if (!generatingDocument)
{
    // Keeps sessions valid across restarts, with each key's secret encrypted under a key derived from the KEK.
    dataProtection.PersistKeysToFileSystem(new DirectoryInfo(keyRing));
    builder.Services.AddSingleton<IConfigureOptions<KeyManagementOptions>>(services =>
        new ConfigureOptions<KeyManagementOptions>(options => options.XmlEncryptor = new KeyRingEncryptor(services)));
}
builder.Services.AddAuthentication("operator-or-console")
    .AddPolicyScheme("operator-or-console", null, options =>
        options.ForwardDefaultSelector = http => http.Request.Headers.Authorization.ToString().StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
            ? OperatorTokenAuthentication.SchemeName : CookieAuthenticationDefaults.AuthenticationScheme)
    .AddScheme<AuthenticationSchemeOptions, OperatorTokenAuthentication>(OperatorTokenAuthentication.SchemeName, _ => { })
    .AddCookie(options =>
    {
        options.Cookie.Name = "octopushy_session";
        options.Cookie.HttpOnly = true;
        options.Cookie.SameSite = SameSiteMode.Strict;
        options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        options.ExpireTimeSpan = TimeSpan.FromHours(12);
        options.SlidingExpiration = true;
        // Revoked by sign-out, and ended by Octopushy:Sessions:AbsoluteLifetimeDays however often it is used.
        options.Events.OnValidatePrincipal = Sessions.ValidateAsync;
        options.Events.OnRedirectToLogin = context =>
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return Task.CompletedTask;
        };
        options.Events.OnRedirectToAccessDenied = context =>
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    });
builder.Services.AddAuthorization();
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy(AccountEndpoints.LoginRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1) }));
    // Its own policy, so failed restores never use up an address's sign-in attempts. Each wrong passphrase costs a key derivation.
    options.AddPolicy(Octopushy.Server.Backups.BackupEndpoints.RestoreRateLimit, context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(15) }));
    // One operator, so one partition: six test events a minute.
    options.AddPolicy(Octopushy.Server.Notifications.WebhookEndpoints.TestRateLimit, _ => RateLimitPartition.GetFixedWindowLimiter(
        "webhook-test", _ => new FixedWindowRateLimiterOptions { PermitLimit = 6, Window = TimeSpan.FromMinutes(1) }));
});
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.Strict);
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<ApiExceptionHandler>();
builder.Services.AddOpenApi();
var apiAddresses = ApiListener.Resolve(settings.ApiBindAddress);
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    if (settings.TrustForwardedHeaders)
    {
        // The API port is reached through the frontend's web server; nobody else may name the client's address.
        options.KnownIPNetworks.Clear();
        options.KnownProxies.Clear();
        foreach (var network in ApiListener.TrustedNetworks(settings.TrustedProxies, apiAddresses, ApiListener.Interfaces()))
        {
            options.KnownIPNetworks.Add(network);
        }
    }
});

builder.WebHost.ConfigureKestrel((context, kestrel) =>
{
    foreach (var address in apiAddresses)
    {
        kestrel.Listen(address, settings.ApiPort, listen => listen.Protocols = HttpProtocols.Http1);
    }
    kestrel.Listen(IPAddress.Parse(settings.AgentChannel.BindAddress), settings.AgentChannel.Port, listen =>
    {
        listen.Protocols = HttpProtocols.Http1AndHttp2;
        listen.UseHttps(https =>
        {
            var ca = kestrel.ApplicationServices.GetRequiredService<AgentCertificateAuthority>();
            https.ServerCertificateSelector = (_, _) => ca.ServerCertificate();
            // Enrollment and the CA download need no certificate; the agent channel checks for one.
            https.ClientCertificateMode = ClientCertificateMode.AllowCertificate;
            https.ClientCertificateValidation = (certificate, _, _) => ca.ValidateClientCertificate(certificate);
        });
    });
});

var app = builder.Build();

// A database from an earlier release is refused before anything touches it.
static async Task<bool> RefusedAsync(OctopushyDb db, ILogger logger)
{
    try
    {
        await SchemaHistory.RefuseUnknownMigrationsAsync(db.Database, CancellationToken.None);
        return false;
    }
    catch (FreshDatabaseRequiredException e)
    {
        logger.LogCritical("{Reason}", e.Message);
        return true;
    }
}

var refused = false;
if (args is ["migrate", ..])
{
    await using (var scope = app.Services.CreateAsyncScope())
    {
        var db = scope.ServiceProvider.GetRequiredService<OctopushyDb>();
        refused = await RefusedAsync(db, app.Logger);
        if (!refused)
        {
            await db.Database.MigrateAsync();
            app.Logger.LogInformation("The database schema is up to date.");
        }
    }

    await StopAsync(refused);
    return;
}

if (args is ["backup" or "restore", ..])
{
    await StopAsync(!await Octopushy.Server.Backups.BackupCommands.RunAsync(app, args, settings));
    return;
}

if (!generatingDocument)
{
    // Before schema initialization, background work, or accepting an agent connection.
    await app.Services.GetRequiredService<ServerOwnership>().AcquireAsync(CancellationToken.None);
    await using (var scope = app.Services.CreateAsyncScope())
    {
        var db = scope.ServiceProvider.GetRequiredService<OctopushyDb>();
        refused = await RefusedAsync(db, app.Logger);
        if (!refused)
        {
            if (settings.MigrateOnStart)
            {
                await db.Database.MigrateAsync();
            }
            else if ((await db.Database.GetPendingMigrationsAsync()).Any())
            {
                throw new InvalidOperationException("The database schema is out of date; run 'octopushy-server migrate' first.");
            }

            await KeyEncryptionKey.InitializeAsync(db, settings, app.Logger, CancellationToken.None);
            KeyRingCipher.EncryptExisting(keyRing, app.Services.GetRequiredService<KeyEncryptionKey>(), app.Logger);
            await app.Services.GetRequiredService<AgentCertificateAuthority>().InitializeAsync(CancellationToken.None);
            await app.Services.GetRequiredService<SetupCode>().EnsureAsync(db, CancellationToken.None);
        }
    }

    if (refused)
    {
        await StopAsync(refused);
        return;
    }
}

// Only the API port has a proxy in front of it. Agents connect to theirs directly, so a forwarded header there is the
// agent's own word, and the address it connects from decides which guest it runs on.
app.UseWhen(context => context.Connection.LocalPort != settings.AgentChannel.Port, api => api.UseForwardedHeaders());
// Each port serves only its own endpoints, by the port the connection arrived on rather than
// the Host header, so a proxy may keep the browser's host name.
app.Use(async (context, next) =>
{
    var onAgentPort = context.Connection.LocalPort == settings.AgentChannel.Port;
    var path = context.Request.Path;
    var agentPath = path.StartsWithSegments("/agent") || path.Value?.StartsWith("/octopushy.agent.v1.", StringComparison.Ordinal) == true;
    if (onAgentPort != agentPath)
    {
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        return;
    }

    await next();
});
app.UseExceptionHandler();
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();
// Authorization may select the cookie explicitly, even when a Bearer token was sent.
app.Use(async (context, next) =>
{
    var request = context.Request;
    var cookieAuthenticated = context.User.Identities.Any(identity =>
        identity.IsAuthenticated && identity.AuthenticationType == CookieAuthenticationDefaults.AuthenticationScheme);
    if (cookieAuthenticated && (HttpMethods.IsPost(request.Method) || HttpMethods.IsPut(request.Method)
        || HttpMethods.IsPatch(request.Method) || HttpMethods.IsDelete(request.Method)))
    {
        var sameOrigin = request.Headers.TryGetValue("Sec-Fetch-Site", out var fetchSite)
            ? fetchSite == "same-origin"
            : Uri.TryCreate(request.Headers.Origin.ToString(), UriKind.Absolute, out var origin)
                && Uri.TryCreate($"{request.Scheme}://{request.Host}", UriKind.Absolute, out var target)
                && Uri.Compare(origin, target, UriComponents.AbsoluteUri, UriFormat.UriEscaped, StringComparison.OrdinalIgnoreCase) == 0;
        if (!sameOrigin)
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
    }

    await next();
});

// The build writes the document without this endpoint (GetDocument.Insider), and the frontend reads that file.
app.MapOpenApi("/api/openapi/{documentName}.json").RequireAuthorization();
app.MapGet("/api/health", async (OctopushyDb db, EngineHealth health, CancellationToken cancellationToken) =>
{
    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
    timeout.CancelAfter(TimeSpan.FromSeconds(5));
    var healthy = false;
    try
    {
        healthy = health.IsFresh && await db.Database.CanConnectAsync(timeout.Token);
    }
    catch (Exception e) when (e is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
    {
        // This unauthenticated endpoint reports no database or exception details.
    }
    return Results.Json(new { status = healthy ? "ok" : "unhealthy" }, statusCode: healthy ? 200 : 503);
}).ExcludeFromDescription();
app.MapAccount();
app.MapOperatorTokens();
Octopushy.Server.Backups.BackupEndpoints.MapBackups(app);
app.MapApi();

app.MapGrpcService<EnrollmentService>();
app.MapGrpcService<AgentChannelService>();
app.MapGet("/agent/ca.pem", (AgentCertificateAuthority ca) => Results.Text(ca.CertificatePem, "application/x-pem-file"))
    .ExcludeFromDescription();

await app.RunAsync();

// Disposing the application flushes the log before the process exits.
async Task StopAsync(bool failed)
{
    await app.DisposeAsync();
    if (failed)
    {
        Environment.ExitCode = 1;
    }
}

/// <summary>Exposed for integration tests.</summary>
public partial class Program;

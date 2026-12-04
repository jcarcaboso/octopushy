using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Octopushy.Server.Auth;
using Octopushy.Server.Data;
using Octopushy.Server.Options;
using Octopushy.Server.Orchestration;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>What the backup dialog shows before a download: what leaving secrets out would leave out, and what is not settled.</summary>
public sealed record BackupSummaryDto(int SecretEntries, int SystemKeys, int Agents, IReadOnlyList<UnsettledRun> UnsettledRuns);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BackupRequest(string Password, string Passphrase, bool IncludeSecrets = true);

/// <summary>What a restore restored, from the backup's manifest. The server stops once this is sent.</summary>
public sealed record RestoreSummaryDto(
    DateTimeOffset CreatedAt,
    string AppVersion,
    string CreatedBy,
    bool IncludesSecrets,
    IReadOnlyList<string> OmittedKeys,
    IReadOnlyDictionary<string, int> Counts,
    IReadOnlyList<UnsettledRun> UnsettledRuns);

/// <summary>
/// The body of a restore, for the API's description only: the handler reads the parts itself, as they arrive, in this order.
/// </summary>
public sealed record RestoreUpload(string Passphrase, IFormFile File);

public static class BackupEndpoints
{
    public static void MapBackups(this IEndpointRouteBuilder app)
    {
        // A backup holds every secret: only an interactive session may take one, never an operator token.
        var console = new AuthorizationPolicyBuilder(CookieAuthenticationDefaults.AuthenticationScheme).RequireAuthenticatedUser().Build();
        var system = app.MapGroup("/api/system")
            .WithTags("System")
            .RequireAuthorization(console)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

        system.MapGet("/backup", async (OctopushyDb db, SystemBackups backups, CancellationToken ct) =>
        {
            var secretEntries = await db.StoreEntries.CountAsync(e => e.Visibility == Visibilities.Secret && !e.Key.StartsWith(VariableStore.SystemScope), ct);
            // The system/ keys a backup without secrets leaves out: all but the containers' plain host-key pins.
            var systemKeys = await db.StoreEntries.CountAsync(e => e.Key.StartsWith(VariableStore.SystemScope)
                && !(e.Visibility == Visibilities.Plain && e.Key.StartsWith(ContainerHostKeys.Prefix)), ct);
            return TypedResults.Ok(new BackupSummaryDto(secretEntries, systemKeys, await db.Agents.CountAsync(ct), await backups.UnsettledRunsAsync(ct)));
        })
            .WithName("getBackupSummary");

        system.MapPost("/backup", async Task<Results<PushStreamHttpResult, ProblemHttpResult>> (BackupRequest request, HttpContext http, OctopushyDb db,
            AccountLoginLimiter limiter, SystemBackups backups, BackupGate gate, TimeProvider clock, CancellationToken ct) =>
        {
            if (await AccountEndpoints.ReverifyAsync(http, db, limiter, request.Password, ct) is { } refused)
                return refused;
            if (request.Passphrase.Length < BackupCipher.MinimumPassphraseLength)
                return TypedResults.Problem(title: $"Use a passphrase of at least {BackupCipher.MinimumPassphraseLength} characters.", statusCode: StatusCodes.Status400BadRequest);
            // One backup at a time, a scheduled one included; held until the download is written.
            if (!gate.TryEnter())
                return TypedResults.Problem(title: "A backup is being written. Try again once it is done.", statusCode: StatusCodes.Status409Conflict);
            http.Response.Headers.CacheControl = "no-store";
            var name = $"octopushy-{clock.GetUtcNow().UtcDateTime:yyyyMMdd-HHmmss}{BackupCipher.Extension}";
            var user = http.User.Identity!.Name!;
            // Written as it is read, from one snapshot. An error half way aborts the response, and the file reads as cut short.
            return TypedResults.Stream(async output =>
            {
                try
                {
                    await backups.ExportAsync(output, request.Passphrase, request.IncludeSecrets, user, http.RequestAborted);
                }
                finally
                {
                    gate.Release();
                }
            }, "application/octet-stream", name);
        })
            .Produces(StatusCodes.Status200OK, typeof(Stream), "application/octet-stream")
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .WithName("createBackup")
            .WithDescription("Downloads an encrypted backup. Needs the signed-in user's password; operator tokens cannot take one. See docs/backups.md.")
            .RequireRateLimiting(AccountEndpoints.LoginRateLimit);

        BackupScheduleEndpoints.MapBackupSchedule(system);

        app.MapPost("/api/setup/restore", async Task<Results<Ok<RestoreSummaryDto>, NotFound, ProblemHttpResult>> (
            [FromHeader(Name = SetupCodeHeader)] string? setupCode, HttpContext http, OctopushyDb db, SetupCode setup, RunEngine engine,
            IOptions<OctopushyOptions> options, IHostApplicationLifetime lifetime, ILogger<SystemBackups> logger, CancellationToken ct) =>
        {
            // Nothing of the body is read until both checks pass: once there is an account this endpoint is not there, and
            // without the setup code nobody may send a file larger than any other request.
            if (await db.Users.AnyAsync(ct))
                return TypedResults.NotFound();
            if (string.IsNullOrEmpty(setupCode) || !setup.Matches(setupCode))
                return TypedResults.Problem(title: "The setup code is wrong.", statusCode: StatusCodes.Status403Forbidden);

            var limit = options.Value.Backups.MaxRestoreBytes;
            if (http.Request.ContentLength > limit)
                return TooLarge(limit);
            if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size)
                size.MaxRequestBodySize = limit;
            if (!MediaTypeHeaderValue.TryParse(http.Request.ContentType, out var media) || !media.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase)
                || HeaderUtilities.RemoveQuotes(media.Boundary).Value is not { Length: > 0 and <= 200 } boundary)
                return TypedResults.Problem(title: "Send the passphrase and the file as multipart/form-data.", statusCode: StatusCodes.Status415UnsupportedMediaType);

            BackupManifest manifest;
            try
            {
                var reader = new MultipartReader(boundary, http.Request.Body) { HeadersLengthLimit = 16 * 1024 };
                if (await NextPartAsync(reader, "passphrase", ct) is not { } passphrasePart)
                    return PartsOutOfOrder();
                if (await ReadFieldAsync(passphrasePart.Body, ct) is not { } passphrase)
                    return TypedResults.Problem(title: "The passphrase is longer than any a backup takes.", statusCode: StatusCodes.Status400BadRequest);
                if (await NextPartAsync(reader, "file", ct) is not { } filePart)
                    return PartsOutOfOrder();

                // Read as it arrives: the header and the passphrase are checked before the engine's lock is taken.
                await using var content = await BackupCipher.OpenAsync(filePart.Body, passphrase, ct);
                // Under the engine's lock, so no background work writes while the installation is replaced.
                manifest = await engine.ExecuteAsync((_, services) => services.GetRequiredService<SystemBackups>().RestoreAsync(content, ct), ct);
            }
            catch (BackupException e)
            {
                return TypedResults.Problem(title: e.Message, type: BackupFailures.Type(e.Failure),
                    statusCode: e.Failure == BackupFailures.NotEmpty ? StatusCodes.Status409Conflict : StatusCodes.Status400BadRequest);
            }
            catch (BadHttpRequestException e) when (e.StatusCode == StatusCodes.Status413PayloadTooLarge)
            {
                return TooLarge(limit);
            }
            catch (Exception e) when (e is InvalidDataException or IOException && e is not BadHttpRequestException)
            {
                // The multipart framing itself is broken; nothing was written.
                return TypedResults.Problem(title: "The upload is not a well-formed multipart/form-data body.", statusCode: StatusCodes.Status400BadRequest);
            }

            if (Count(manifest, "users") > 0)
                setup.Remove();
            // What the server loaded at start, such as the agent CA, is not what was restored: it starts again, as it does
            // when it loses its database lock. The deployment's restart policy brings it back.
            http.Response.OnCompleted(() =>
            {
                logger.LogWarning("Stopping after the restore, so the server starts again with what was restored.");
                lifetime.StopApplication();
                return Task.CompletedTask;
            });
            return TypedResults.Ok(Summary(manifest));
        })
            .AllowAnonymous()
            .DisableAntiforgery()
            .WithTags("System")
            .WithName("restoreBackup")
            .WithDescription($"Restores a backup into an installation without an account. The setup code goes in the {SetupCodeHeader} header. "
                + "The body is multipart/form-data with the field passphrase first and then the part file, in that order. Answers 404 once an "
                + "account exists. The server stops once it answered; see docs/backups.md.")
            .Accepts<RestoreUpload>("multipart/form-data")
            .Produces(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status413PayloadTooLarge)
            .ProducesProblem(StatusCodes.Status415UnsupportedMediaType)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireRateLimiting(RestoreRateLimit);
    }

    /// <summary>The header the setup code of a restore comes in, so it is checked before the body is read.</summary>
    public const string SetupCodeHeader = "X-Octopushy-Setup-Code";

    /// <summary>Restores from one address, apart from sign-in, so failed restores never keep anyone from signing in.</summary>
    public const string RestoreRateLimit = "setup-restore";

    private const int MaxPassphraseBytes = 4096;

    private static ProblemHttpResult TooLarge(long limit) =>
        TypedResults.Problem(title: $"The file is larger than the {limit / (1024 * 1024)} MiB a restore takes here. Use the server's restore command.",
            statusCode: StatusCodes.Status413PayloadTooLarge);

    private static ProblemHttpResult PartsOutOfOrder() =>
        TypedResults.Problem(title: "Send the passphrase field first and then the file, as multipart/form-data.", statusCode: StatusCodes.Status400BadRequest);

    /// <summary>The next part, when it is the form field <paramref name="name"/>; null otherwise.</summary>
    private static async Task<MultipartSection?> NextPartAsync(MultipartReader reader, string name, CancellationToken ct)
    {
        var section = await reader.ReadNextSectionAsync(ct);
        return section?.GetContentDispositionHeader() is { } disposition && disposition.DispositionType.Equals("form-data", StringComparison.OrdinalIgnoreCase)
            && HeaderUtilities.RemoveQuotes(disposition.Name).Equals(name, StringComparison.Ordinal) ? section : null;
    }

    /// <summary>A text field of at most <see cref="MaxPassphraseBytes"/>; null when it is longer.</summary>
    private static async Task<string?> ReadFieldAsync(Stream body, CancellationToken ct)
    {
        var buffer = new byte[MaxPassphraseBytes + 1];
        var read = await BackupCipher.ReadFullyAsync(body, buffer, ct);
        return read > MaxPassphraseBytes ? null : System.Text.Encoding.UTF8.GetString(buffer, 0, read);
    }

    private static int Count(BackupManifest manifest, string section) => manifest.Sections.FirstOrDefault(s => s.Name == section)?.Rows ?? 0;

    public static RestoreSummaryDto Summary(BackupManifest manifest) =>
        new(manifest.CreatedAt, manifest.AppVersion, manifest.CreatedBy, manifest.IncludesSecrets, manifest.OmittedKeys,
            manifest.Sections.ToDictionary(s => s.Name, s => s.Rows), manifest.UnsettledRuns);
}

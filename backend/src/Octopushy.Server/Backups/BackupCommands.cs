using Microsoft.EntityFrameworkCore;
using Octopushy.Server.Auth;
using Octopushy.Server.Data;
using Octopushy.Server.Options;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>
/// <c>octopushy-server backup &lt;file&gt; [--without-secrets]</c> and <c>octopushy-server restore &lt;file&gt;</c>, for
/// installations run without the web interface at hand. The passphrase comes from <see cref="PassphraseVariable"/>, or as
/// one line on standard input. See docs/backups.md.
/// </summary>
public static class BackupCommands
{
    public const string PassphraseVariable = "OCTOPUSHY_BACKUP_PASSPHRASE";

    /// <summary>Who a backup the command wrote names as its author.</summary>
    public const string CommandUser = "cli";

    /// <summary>Runs the command; false when it failed, after logging why.</summary>
    public static async Task<bool> RunAsync(WebApplication app, string[] args, OctopushyOptions settings)
    {
        try
        {
            return args switch
            {
                ["backup", var file] when !file.StartsWith("--", StringComparison.Ordinal) => await BackupAsync(app, file, includeSecrets: true),
                ["backup", var file, "--without-secrets"] => await BackupAsync(app, file, includeSecrets: false),
                ["backup", "--without-secrets", var file] => await BackupAsync(app, file, includeSecrets: false),
                ["restore", var file] => await RestoreAsync(app, file, settings),
                _ => Usage(app.Logger),
            };
        }
        catch (Exception e) when (e is BackupException or InvalidOperationException or IOException or UnauthorizedAccessException
                                      or ArgumentException or FreshDatabaseRequiredException)
        {
            app.Logger.LogCritical("{Reason}", e.Message);
            return false;
        }
    }

    private static bool Usage(ILogger logger)
    {
        logger.LogCritical("Use 'backup <file> [--without-secrets]' or 'restore <file>'. The passphrase is read from {Variable} or one line on standard input.",
            PassphraseVariable);
        return false;
    }

    private static string Passphrase()
    {
        var passphrase = Environment.GetEnvironmentVariable(PassphraseVariable) is { Length: > 0 } set ? set : Console.In.ReadLine();
        return string.IsNullOrEmpty(passphrase)
            ? throw new ArgumentException($"Give the passphrase in {PassphraseVariable} or as one line on standard input.")
            : passphrase.TrimEnd('\r', '\n');
    }

    private static async Task CheckSchemaAsync(OctopushyDb db, bool migrate)
    {
        await SchemaHistory.RefuseUnknownMigrationsAsync(db.Database, CancellationToken.None);
        if (migrate)
            await db.Database.MigrateAsync();
        else if ((await db.Database.GetPendingMigrationsAsync()).Any())
            throw new InvalidOperationException("The database schema is out of date; run 'octopushy-server migrate' first.");
    }

    private static async Task<bool> BackupAsync(WebApplication app, string file, bool includeSecrets)
    {
        var passphrase = Passphrase();
        if (File.Exists(file))
            throw new IOException($"{file} exists already; choose another name.");
        await using var scope = app.Services.CreateAsyncScope();
        await CheckSchemaAsync(scope.ServiceProvider.GetRequiredService<OctopushyDb>(), migrate: false);
        var partial = file + ".partial";
        try
        {
            BackupManifest manifest;
            await using (var output = new FileStream(partial, new FileStreamOptions
            {
                Mode = FileMode.CreateNew,
                Access = FileAccess.Write,
                UnixCreateMode = OperatingSystem.IsWindows() ? null : UnixFileMode.UserRead | UnixFileMode.UserWrite,
            }))
            {
                manifest = await scope.ServiceProvider.GetRequiredService<SystemBackups>()
                    .ExportAsync(output, passphrase, includeSecrets, CommandUser, CancellationToken.None);
                await output.FlushAsync();
                output.Flush(flushToDisk: true);
            }

            File.Move(partial, file);
            app.Logger.LogInformation("Wrote the backup {File} {Secrets} secrets: {Rows} rows. Keep the passphrase apart from it.", file,
                includeSecrets ? "with" : "without", manifest.Sections.Sum(s => s.Rows));
            return true;
        }
        finally
        {
            File.Delete(partial);
        }
    }

    private static async Task<bool> RestoreAsync(WebApplication app, string file, OctopushyOptions settings)
    {
        var passphrase = Passphrase();
        // Never beside a running server, which would keep what it loaded at start.
        await app.Services.GetRequiredService<ServerOwnership>().AcquireAsync(CancellationToken.None);
        await using var scope = app.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<OctopushyDb>();
        await CheckSchemaAsync(db, settings.MigrateOnStart);
        await KeyEncryptionKey.InitializeAsync(db, settings, app.Logger, CancellationToken.None);

        await using var input = File.OpenRead(file);
        await using var content = await BackupCipher.OpenAsync(input, passphrase, CancellationToken.None);
        var manifest = await scope.ServiceProvider.GetRequiredService<SystemBackups>().RestoreAsync(content, CancellationToken.None);
        if (manifest.Sections.FirstOrDefault(s => s.Name == "users")?.Rows > 0)
            app.Services.GetRequiredService<SetupCode>().Remove();
        app.Logger.LogInformation("Agents are paused: review the guests before resuming them. OpenTofu state is as of the backup.");
        if (manifest.OmittedKeys.Count > 0)
            app.Logger.LogWarning("The backup left out the values of {Count} keys; enter them again: {Keys}", manifest.OmittedKeys.Count,
                string.Join(", ", manifest.OmittedKeys));
        return true;
    }
}

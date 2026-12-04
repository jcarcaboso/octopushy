using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Octopushy.Server.Auth;
using Octopushy.Server.Data;
using Octopushy.Server.Notifications;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>How the last scheduled backup went. A success does not clear the last failure, which stays for reference.</summary>
/// <param name="PruneWarning">
/// What the last backup that succeeded could not delete of the old ones, such as deletes refused for want of
/// permission to delete; null when it deleted what it should. It never fails the backup.
/// </param>
public sealed record BackupLastRunDto(
    DateTimeOffset? AttemptAt,
    DateTimeOffset? SuccessAt,
    string? SuccessFile,
    DateTimeOffset? FailureAt,
    string? FailureCode,
    string? FailureDetail,
    int ConsecutiveFailures,
    string? PruneWarning);

/// <summary>
/// The S3 bucket scheduled backups go to when <see cref="BackupScheduleDto.DestinationKind"/> is <c>s3</c>. Kept, and shown,
/// while the directory is used. Never the secret key: only whether one is stored.
/// </summary>
/// <param name="Endpoint">The endpoint's URL, <c>scheme://host[:port]</c>; null until set.</param>
/// <param name="Region">The region requests are signed for, <c>us-east-1</c> unless set.</param>
/// <param name="Bucket">The bucket's name; null until set.</param>
/// <param name="Prefix">What every key starts with: empty, or ending in <c>/</c>.</param>
/// <param name="PathStyle">Whether the bucket is in the path (<c>https://host/bucket/key</c>), as MinIO and Garage need, or in the host name.</param>
/// <param name="AccessKeyId">The access key's ID; null until set.</param>
/// <param name="SecretKeySet">Whether a secret key is stored. It is not after restoring a backup without secrets.</param>
/// <param name="CertificateSha256">The pinned SHA-256 of the endpoint's certificate, 64 lowercase hex digits; null when its chain is checked.</param>
/// <param name="DeleteOld">Whether the server deletes its own backups beyond <c>keep</c>; when false, old backups are the bucket lifecycle's job.</param>
/// <param name="Insecure">Whether the endpoint is plain <c>http</c>: requests and backups cross the network without TLS.</param>
public sealed record BackupS3SettingsDto(
    string? Endpoint,
    string Region,
    string? Bucket,
    string Prefix,
    bool PathStyle,
    string? AccessKeyId,
    bool SecretKeySet,
    string? CertificateSha256,
    bool DeleteOld,
    bool Insecure);

/// <summary>
/// The backup schedule, its last run, and its destination as it answered just now. Never the passphrase or the S3 secret
/// key: only whether each is stored.
/// </summary>
/// <param name="DestinationKind">Where backups go: <c>directory</c> (the mounted directory, the default) or <c>s3</c>.</param>
/// <param name="S3">The S3 settings, whichever destination is used.</param>
/// <param name="Destination">The destination in use, as it answered just now.</param>
/// <param name="Files">This installation's backups at the destination, newest first.</param>
/// <param name="OtherFiles">How many other <c>.opyb</c> backups the destination holds: other installations' or put there by hand. Never deleted.</param>
public sealed record BackupScheduleDto(
    bool Enabled,
    string Schedule,
    string Timezone,
    bool IncludeSecrets,
    int Keep,
    bool PassphraseSet,
    DateTimeOffset? ChangedAt,
    string? ChangedBy,
    DateTimeOffset? NextRunAt,
    bool Running,
    BackupLastRunDto LastRun,
    string DestinationKind,
    BackupS3SettingsDto S3,
    BackupDestinationDto Destination,
    IReadOnlyList<BackupFileDto> Files,
    int OtherFiles,
    string InstallationId);

/// <summary>
/// The S3 settings of a change of the backup schedule. Given, it replaces all of them; left out of the change, they stay as
/// they are.
/// </summary>
/// <param name="Endpoint">An absolute <c>http</c> or <c>https</c> URL with no path, query or credentials.</param>
/// <param name="Region">The region to sign for; <c>us-east-1</c> when left out.</param>
/// <param name="Bucket">The bucket, by S3's naming rules.</param>
/// <param name="Prefix">What every key starts with, such as <c>octopushy/</c>. A leading <c>/</c> is dropped and a trailing one added. Empty when left out.</param>
/// <param name="PathStyle">Bucket in the path; true when left out.</param>
/// <param name="SecretKey">Replaces the stored secret key; null keeps it.</param>
/// <param name="CertificateSha256">The endpoint certificate's SHA-256 as 64 hex digits, colons allowed, to trust it in place of its chain; needs https. Null or empty checks the chain.</param>
/// <param name="DeleteOld">Whether the server deletes its own backups beyond <c>keep</c>; true when left out.</param>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BackupS3Update(
    string? Endpoint = null,
    string? Region = null,
    string? Bucket = null,
    string? Prefix = null,
    bool? PathStyle = null,
    string? AccessKeyId = null,
    string? SecretKey = null,
    string? CertificateSha256 = null,
    bool? DeleteOld = null);

/// <summary>
/// A change of the backup schedule. <see cref="Passphrase"/> replaces the stored one when given; null keeps it. The signed-in
/// user's password is asked every time.
/// </summary>
/// <param name="DestinationKind"><c>directory</c> or <c>s3</c>; null keeps the one saved, the directory at first.</param>
/// <param name="S3">The S3 settings; null keeps them.</param>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BackupScheduleUpdate(
    bool Enabled,
    string Schedule,
    bool IncludeSecrets,
    int Keep,
    string Password,
    string? Passphrase = null,
    string? Timezone = null,
    string? DestinationKind = null,
    BackupS3Update? S3 = null);

public static class BackupScheduleEndpoints
{
    /// <summary>Maps the schedule under the backup group, which only an interactive session may use.</summary>
    public static void MapBackupSchedule(RouteGroupBuilder system)
    {
        system.MapGet("/backup/schedule", async (OctopushyDb db, ScheduledBackups scheduled, CancellationToken ct) =>
            TypedResults.Ok(await DtoAsync(db, scheduled, ct)))
            .WithName("getBackupSchedule")
            .WithDescription("The backup schedule, how its last backup went, its S3 settings, and its destination as it answers now: the mounted "
                + "directory, or an S3 bucket listed under its prefix (never written to by this look). Never the passphrase or the S3 secret key, "
                + "only whether each is stored. See docs/backups.md.");

        system.MapPut("/backup/schedule", async Task<Results<Ok<BackupScheduleDto>, ProblemHttpResult>> (BackupScheduleUpdate update, HttpContext http,
            OctopushyDb db, AccountLoginLimiter limiter, VariableStore store, ScheduledBackups scheduled, TimeProvider clock, CancellationToken ct) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            if (await AccountEndpoints.ReverifyAsync(http, db, limiter, update.Password ?? "", ct) is { } refused)
                return refused;
            var now = clock.GetUtcNow();
            var cron = update.Schedule?.Trim() ?? "";
            var timezone = string.IsNullOrWhiteSpace(update.Timezone) ? ScheduledBackups.DefaultTimezone : update.Timezone.Trim();
            if (ScheduledBackups.ScheduleProblem(cron, timezone, now) is { } problem)
                return BadRequest(problem);
            if (update.Keep is < ScheduledBackups.MinKeep or > ScheduledBackups.MaxKeep)
                return BadRequest($"Keep between {ScheduledBackups.MinKeep} and {ScheduledBackups.MaxKeep} backups.");
            if (update.Passphrase is { Length: < BackupCipher.MinimumPassphraseLength })
                return BadRequest($"Use a passphrase of at least {BackupCipher.MinimumPassphraseLength} characters.");
            if (update.DestinationKind is { } kind && !BackupDestinationKinds.IsKnown(kind))
                return BadRequest("The destination is directory or s3.");
            BackupS3Settings? s3 = null;
            string? secretKey = null;
            if (update.S3 is { } given)
            {
                if (S3Problem(given, out s3, out secretKey) is { } s3Problem)
                    return BadRequest(s3Problem);
            }

            await scheduled.SettingsLock.WaitAsync(ct);
            try
            {
                if (update.Enabled && update.Passphrase is null && !await ScheduledBackups.PassphraseSetAsync(db, ct))
                    return BadRequest("Give a passphrase: scheduled backups are encrypted with one, and none is stored yet.");
                var schedule = await db.BackupSchedules.FirstOrDefaultAsync(ct);
                if (schedule is null)
                {
                    schedule = new BackupSchedule();
                    db.BackupSchedules.Add(schedule);
                }

                var destination = update.DestinationKind ?? schedule.Destination;
                var settings = update.S3 is null ? BackupS3Settings.From(schedule) : s3;
                if (destination == BackupDestinationKinds.S3)
                {
                    if (settings is null)
                        return BadRequest("Give the S3 endpoint, bucket and access key ID to write backups to a bucket.");
                    if (secretKey is null && !await ScheduledBackups.S3SecretKeySetAsync(db, ct))
                        return BadRequest("Give the S3 secret key: none is stored yet.");
                }

                var timing = db.Entry(schedule).State == EntityState.Added || schedule.Enabled != update.Enabled || schedule.Cron != cron
                    || schedule.Timezone != timezone;
                var destinationChanged = schedule.Destination != destination
                    || destination == BackupDestinationKinds.S3 && BackupS3Settings.From(schedule) != settings;
                var changed = timing || destinationChanged || schedule.IncludeSecrets != update.IncludeSecrets || schedule.Keep != update.Keep
                    || update.S3 is not null && BackupS3Settings.From(schedule) != s3;
                (schedule.Enabled, schedule.Cron, schedule.Timezone, schedule.IncludeSecrets, schedule.Keep, schedule.Destination) =
                    (update.Enabled, cron, timezone, update.IncludeSecrets, update.Keep, destination);
                if (update.S3 is not null)
                    Apply(schedule, s3);
                if (update.Passphrase is { } passphrase)
                    await store.AddInternalAsync(ScheduledBackups.PassphraseKey, passphrase, Visibilities.Secret, "The passphrase scheduled backups are encrypted with.", ct);
                if (secretKey is not null)
                    await store.AddInternalAsync(ScheduledBackups.S3SecretKeyKey, secretKey, Visibilities.Secret,
                        "The secret key of the S3 bucket scheduled backups are written to.", ct);
                if (changed || update.Passphrase is not null || secretKey is not null)
                {
                    var user = http.User.Identity!.Name!;
                    // A new time, or turned on again, is from now: a time it fell due before is not owed. Changing only what
                    // is kept, where it goes, or the passphrase forgives no time that is owed.
                    if (timing)
                        (schedule.ChangedAt, schedule.ChangedBy) = (now, user);
                    NotificationHub.BackupScheduleChanged(db, user, schedule, update.Passphrase is not null, now, destinationChanged, secretKey is not null);
                    await db.SaveChangesAsync(ct);
                }
            }
            finally
            {
                scheduled.SettingsLock.Release();
            }

            return TypedResults.Ok(await DtoAsync(db, scheduled, ct));
        })
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .WithName("updateBackupSchedule")
            .WithDescription("Saves the backup schedule. Needs the signed-in user's password every time. A passphrase replaces the stored one; "
                + "turning the schedule on needs one stored or given. The schedule is five cron fields in the time zone, at most once an hour. "
                + "destinationKind chooses the mounted directory or an S3 bucket; s3, when given, replaces every S3 setting, and its secretKey "
                + "replaces the stored one (null keeps it). Choosing s3 needs an endpoint, bucket, access key ID and a secret key stored or given. "
                + "Answers 400 with a problem whose title says what is wrong.")
            .RequireRateLimiting(AccountEndpoints.LoginRateLimit);

        system.MapPost("/backup/schedule/run", async Task<Results<Accepted, ProblemHttpResult>> (HttpContext http, OctopushyDb db,
            ScheduledBackups scheduled, CancellationToken ct) =>
        {
            if (!await db.BackupSchedules.AnyAsync(ct) || !await ScheduledBackups.PassphraseSetAsync(db, ct))
                return BadRequest("Save the schedule with a passphrase first.");
            if (!scheduled.TryStartNow(http.User.Identity!.Name!))
                return TypedResults.Problem(title: "A backup is being written. Try again once it is done.", statusCode: StatusCodes.Status409Conflict);
            return TypedResults.Accepted((string?)null);
        })
            .Produces(StatusCodes.Status202Accepted)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .WithName("runScheduledBackup")
            .WithDescription("Starts a backup to the schedule's destination now, with its settings and passphrase, and answers at once. "
                + "Answers 409 while another backup is being written. How it went shows in the schedule's last run.");
    }

    /// <summary>Why the S3 settings cannot be used, or null with them normalised and the secret key, when one is given.</summary>
    internal static string? S3Problem(BackupS3Update given, out BackupS3Settings? settings, out string? secretKey)
    {
        settings = null;
        secretKey = null;
        string?[] problems =
        [
            BackupS3Rules.Endpoint(given.Endpoint, out var endpoint),
            BackupS3Rules.Region(given.Region, out var region),
            BackupS3Rules.Bucket(given.Bucket, out var bucket),
            BackupS3Rules.Prefix(given.Prefix, out var prefix),
            BackupS3Rules.AccessKeyId(given.AccessKeyId, out var accessKeyId),
            BackupS3Rules.CertificateSha256(given.CertificateSha256, out var pin),
        ];
        if (problems.FirstOrDefault(p => p is not null) is { } problem)
            return problem;
        if (pin is not null && !endpoint.StartsWith("https:", StringComparison.Ordinal))
            return "A certificate pin needs an https endpoint.";
        if (given.SecretKey is { } secret)
        {
            if (BackupS3Rules.SecretKey(secret, out var normalised) is { } secretProblem)
                return secretProblem;
            secretKey = normalised;
        }

        settings = new BackupS3Settings(endpoint, region, bucket, prefix, given.PathStyle ?? true, accessKeyId, pin, given.DeleteOld ?? true);
        return null;
    }

    private static void Apply(BackupSchedule schedule, BackupS3Settings? s3)
    {
        if (s3 is null)
            return;
        (schedule.S3Endpoint, schedule.S3Region, schedule.S3Bucket, schedule.S3Prefix) = (s3.Endpoint, s3.Region, s3.Bucket, s3.Prefix);
        (schedule.S3PathStyle, schedule.S3AccessKeyId, schedule.S3CertificateSha256, schedule.S3DeleteOld) =
            (s3.PathStyle, s3.AccessKeyId, s3.CertificateSha256, s3.DeleteOld);
    }

    private static ProblemHttpResult BadRequest(string title) => TypedResults.Problem(title: title, statusCode: StatusCodes.Status400BadRequest);

    private static async Task<BackupScheduleDto> DtoAsync(OctopushyDb db, ScheduledBackups scheduled, CancellationToken ct)
    {
        var schedule = await db.BackupSchedules.AsNoTracking().FirstOrDefaultAsync(ct);
        var report = await scheduled.InspectAsync(schedule, ct);
        var s = schedule ?? new BackupSchedule();
        return new BackupScheduleDto(
            s.Enabled,
            s.Cron,
            s.Timezone,
            s.IncludeSecrets,
            s.Keep,
            await ScheduledBackups.PassphraseSetAsync(db, ct),
            schedule?.ChangedAt,
            s.ChangedBy,
            ScheduledBackups.NextRun(s),
            scheduled.Running,
            new BackupLastRunDto(s.LastAttemptAt, s.LastSuccessAt, s.LastSuccessFile, s.LastFailureAt, s.LastFailureCode, s.LastFailureDetail,
                s.ConsecutiveFailures, s.LastPruneWarning),
            s.Destination,
            new BackupS3SettingsDto(s.S3Endpoint, s.S3Region, s.S3Bucket, s.S3Prefix, s.S3PathStyle, s.S3AccessKeyId,
                await ScheduledBackups.S3SecretKeySetAsync(db, ct), s.S3CertificateSha256, s.S3DeleteOld,
                s.S3Endpoint?.StartsWith("http:", StringComparison.Ordinal) == true),
            report.Destination,
            report.Files,
            report.OtherFiles,
            scheduled.Files.InstallationId);
    }
}

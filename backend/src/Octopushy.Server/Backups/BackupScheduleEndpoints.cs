using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Octopushy.Server.Auth;
using Octopushy.Server.Data;
using Octopushy.Server.Notifications;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>How the last scheduled backup went. A success does not clear the last failure, which stays for reference.</summary>
public sealed record BackupLastRunDto(
    DateTimeOffset? AttemptAt,
    DateTimeOffset? SuccessAt,
    string? SuccessFile,
    DateTimeOffset? FailureAt,
    string? FailureCode,
    string? FailureDetail,
    int ConsecutiveFailures);

/// <summary>
/// The backup schedule, its last run, and its directory as it answered just now. Never the passphrase: only whether one is
/// stored.
/// </summary>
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
    BackupDestinationDto Destination,
    IReadOnlyList<BackupFileDto> Files,
    int OtherFiles,
    string InstallationId);

/// <summary>
/// A change of the backup schedule. <see cref="Passphrase"/> replaces the stored one when given; null keeps it. The signed-in
/// user's password is asked every time.
/// </summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record BackupScheduleUpdate(
    bool Enabled,
    string Schedule,
    bool IncludeSecrets,
    int Keep,
    string Password,
    string? Passphrase = null,
    string? Timezone = null);

public static class BackupScheduleEndpoints
{
    /// <summary>Maps the schedule under the backup group, which only an interactive session may use.</summary>
    public static void MapBackupSchedule(RouteGroupBuilder system)
    {
        system.MapGet("/backup/schedule", async (OctopushyDb db, ScheduledBackups scheduled, CancellationToken ct) =>
            TypedResults.Ok(await DtoAsync(db, scheduled, ct)))
            .WithName("getBackupSchedule")
            .WithDescription("The backup schedule, how its last backup went, and its directory as it answers now. Never the passphrase. See docs/backups.md.");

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

                var timing = db.Entry(schedule).State == EntityState.Added || schedule.Enabled != update.Enabled || schedule.Cron != cron
                    || schedule.Timezone != timezone;
                var changed = timing || schedule.IncludeSecrets != update.IncludeSecrets || schedule.Keep != update.Keep;
                (schedule.Enabled, schedule.Cron, schedule.Timezone, schedule.IncludeSecrets, schedule.Keep) =
                    (update.Enabled, cron, timezone, update.IncludeSecrets, update.Keep);
                if (update.Passphrase is { } passphrase)
                    await store.AddInternalAsync(ScheduledBackups.PassphraseKey, passphrase, Visibilities.Secret, "The passphrase scheduled backups are encrypted with.", ct);
                if (changed || update.Passphrase is not null)
                {
                    var user = http.User.Identity!.Name!;
                    // A new time, or turned on again, is from now: a time it fell due before is not owed. Changing only what
                    // is kept or the passphrase forgives no time that is owed.
                    if (timing)
                        (schedule.ChangedAt, schedule.ChangedBy) = (now, user);
                    NotificationHub.BackupScheduleChanged(db, user, schedule, update.Passphrase is not null, now);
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
                + "turning the schedule on needs one stored or given. The schedule is five cron fields in the time zone, at most once an hour.")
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
            .WithDescription("Starts a backup into the schedule's directory now, with its settings and passphrase, and answers at once. "
                + "Answers 409 while another backup is being written. How it went shows in the schedule's last run.");
    }

    private static ProblemHttpResult BadRequest(string title) => TypedResults.Problem(title: title, statusCode: StatusCodes.Status400BadRequest);

    private static async Task<BackupScheduleDto> DtoAsync(OctopushyDb db, ScheduledBackups scheduled, CancellationToken ct)
    {
        var schedule = await db.BackupSchedules.AsNoTracking().FirstOrDefaultAsync(ct);
        var report = await scheduled.InspectAsync(ct);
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
                s.ConsecutiveFailures),
            report.Destination,
            report.Files,
            report.OtherFiles,
            scheduled.Files.InstallationId);
    }
}

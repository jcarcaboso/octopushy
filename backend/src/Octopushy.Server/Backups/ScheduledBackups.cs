using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Octopushy.Definitions;
using Octopushy.Server.Data;
using Octopushy.Server.Notifications;
using Octopushy.Server.Options;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>Why a scheduled backup failed, as <see cref="BackupSchedule.LastFailureCode"/> and the API say it.</summary>
public static class BackupScheduleFailures
{
    /// <summary>The directory does not exist: the share is not mounted, or the deployment does not bind it.</summary>
    public const string DirectoryMissing = "directory-missing";

    /// <summary>
    /// The directory exists but its marker does not, under <see cref="BackupOptions.RequireMarker"/>: the share is not
    /// mounted, and the directory is the empty folder beneath it.
    /// </summary>
    public const string NotMounted = "not-mounted";

    /// <summary>The server may not create a file in the directory, or it is mounted read-only.</summary>
    public const string NotWritable = "not-writable";

    /// <summary>No passphrase is stored for scheduled backups.</summary>
    public const string NoPassphrase = "no-passphrase";

    /// <summary>Writing, flushing or naming the file failed, such as a full disk or a share that went away.</summary>
    public const string WriteFailed = "write-failed";

    /// <summary>Reading what goes into the backup failed, such as a value that does not open with this server's key.</summary>
    public const string ExportFailed = "export-failed";

    /// <summary>The directory did not answer in time, as a share whose server is gone may not.</summary>
    public const string NotResponding = "not-responding";

    /// <summary>Anything else, such as a stored passphrase that does not open or a database error. The server's log says what.</summary>
    public const string Unexpected = "unexpected";

    public static string Describe(string code) => code switch
    {
        DirectoryMissing => "the directory is missing",
        NotMounted => "the share is not mounted",
        NotWritable => "the directory is not writable",
        NoPassphrase => "no passphrase is stored",
        WriteFailed => "the file could not be written",
        ExportFailed => "the backup could not be read from the database",
        NotResponding => "the directory did not answer",
        Unexpected => "an unexpected error",
        _ => code,
    };
}

/// <summary>How the backup directory answered, as the API says it.</summary>
public static class BackupDestinationStates
{
    public const string Available = "available";
    public const string Missing = "missing";
    public const string NotWritable = "not-writable";

    /// <summary>It exists but could not be read, or did not answer in time, as a share that is down may not.</summary>
    public const string Error = "error";
}

/// <summary>
/// One backup at a time in this process, whether the schedule takes it, someone starts it with Run now, or someone downloads
/// one. Two at once would only compete for the database and the share.
/// </summary>
public sealed class BackupGate
{
    private readonly SemaphoreSlim _one = new(1, 1);

    public bool TryEnter() => _one.Wait(0);

    public Task WaitAsync(CancellationToken ct) => _one.WaitAsync(ct);

    public void Release() => _one.Release();

    public bool Busy => _one.CurrentCount == 0;
}

/// <summary>
/// A random id this installation makes once and keeps in its data directory, never in the database, so a backup never
/// carries it and a restored copy has its own. Scheduled backups carry it in their names, and retention deletes only files
/// with it: two installations writing to one directory never delete each other's.
/// </summary>
public sealed partial class InstallationId(IOptions<OctopushyOptions> options)
{
    private readonly Lock _gate = new();
    private string? _value;

    private string FilePath => Path.Combine(options.Value.DataDirectory, "installation-id");

    public string Value
    {
        get
        {
            lock (_gate)
                return _value ??= LoadOrCreate();
        }
    }

    private string LoadOrCreate()
    {
        if (!File.Exists(FilePath))
        {
            try
            {
                using var file = new FileStream(FilePath, new FileStreamOptions
                {
                    Mode = FileMode.CreateNew,
                    Access = FileAccess.Write,
                    UnixCreateMode = OperatingSystem.IsWindows() ? null : UnixFileMode.UserRead | UnixFileMode.UserWrite,
                });
                file.Write(System.Text.Encoding.ASCII.GetBytes(Convert.ToHexStringLower(System.Security.Cryptography.RandomNumberGenerator.GetBytes(6)) + "\n"));
                file.Flush(flushToDisk: true);
            }
            catch (IOException) when (File.Exists(FilePath))
            {
                // Made meanwhile; read it.
            }
        }

        var id = File.ReadAllText(FilePath).Trim();
        return Pattern().IsMatch(id) ? id
            : throw new InvalidOperationException($"{FilePath} does not hold an installation id. Scheduled backups name their files with it; restore the file or delete it to make a new one.");
    }

    [GeneratedRegex("^[0-9a-f]{12}$")]
    private static partial Regex Pattern();
}

/// <summary>A scheduled backup in the directory: its name, size and when it was written.</summary>
public sealed record BackupFileDto(string Name, long Size, DateTimeOffset ModifiedAt);

/// <summary>Where scheduled backups go, and how it answered just now.</summary>
public sealed record BackupDestinationDto(string Directory, string? Label, string State, string? Detail, long? FreeBytes);

/// <summary>The directory as one look at it saw it: its state, this installation's files newest first, and how many other backups it holds.</summary>
public sealed record BackupDirectoryReport(BackupDestinationDto Destination, IReadOnlyList<BackupFileDto> Files, int OtherFiles);

/// <summary>
/// This installation's files in the backup directory: <c>octopushy-&lt;installation id&gt;-&lt;UTC yyyyMMdd-HHmmss&gt;.opyb</c>,
/// and the <c>.partial</c> file each is written as first. Nothing else in the directory is touched.
/// </summary>
public sealed class BackupFiles
{
    private readonly Regex _own;
    private readonly Regex _partial;

    public BackupFiles(string directory, string installationId, bool requireMarker = false)
    {
        Directory = directory;
        InstallationId = installationId;
        RequireMarker = requireMarker;
        var stem = $"^octopushy-{Regex.Escape(installationId)}-[0-9]{{8}}-[0-9]{{6}}{Regex.Escape(BackupCipher.Extension)}";
        _own = new Regex(stem + "$", RegexOptions.CultureInvariant);
        _partial = new Regex(stem + Regex.Escape(PartialSuffix) + "$", RegexOptions.CultureInvariant);
    }

    public const string PartialSuffix = ".partial";

    /// <summary>
    /// The file the deployment puts on the share itself. When it is required and absent, the share is not mounted and the
    /// directory is the folder beneath it: nothing is written there. Never deleted or written by the server.
    /// </summary>
    public const string MarkerName = ".octopushy-backup-destination";

    /// <summary>Whether the directory counts as the destination only while <see cref="MarkerName"/> is in it.</summary>
    public bool RequireMarker { get; }

    /// <summary>Why the directory is not the destination, with the failure code it gives a backup, or null when it is.</summary>
    public (string Code, string Detail)? Absent()
    {
        if (!System.IO.Directory.Exists(Directory))
            return (BackupScheduleFailures.DirectoryMissing, $"{Directory} does not exist. Mount the share on the Proxmox host and bind it into the container.");
        if (RequireMarker && !File.Exists(Path.Combine(Directory, MarkerName)))
            return (BackupScheduleFailures.NotMounted,
                $"The share is not mounted: {Directory} has no {MarkerName} marker. Once the share is up, restart the container so it is bound again.");
        return null;
    }

    public string Directory { get; }

    public string InstallationId { get; }

    public string NameFor(DateTimeOffset at) => $"octopushy-{InstallationId}-{at.UtcDateTime:yyyyMMdd-HHmmss}{BackupCipher.Extension}";

    public bool Owns(string name) => _own.IsMatch(name);

    /// <summary>
    /// How far after now a name's time may be and still count: a little for clocks that differ. A file dated later is ignored,
    /// neither counted nor deleted, so one planted on the share or written by a clock that ran ahead never pushes a new
    /// backup out of those kept.
    /// </summary>
    public static readonly TimeSpan FutureTolerance = TimeSpan.FromMinutes(5);

    /// <summary>The time in one of this installation's names, or null when the name is not its own or its time is not a time.</summary>
    public DateTimeOffset? TimeOf(string name) =>
        Owns(name) && DateTime.TryParseExact(name.AsSpan($"octopushy-{InstallationId}-".Length, 15), "yyyyMMdd-HHmmss",
            System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal,
            out var at)
            ? new DateTimeOffset(at, TimeSpan.Zero)
            : null;

    private static readonly EnumerationOptions TopLevel = new() { RecurseSubdirectories = false, IgnoreInaccessible = true, MatchType = MatchType.Simple };

    /// <summary>
    /// This installation's backups, newest first by the time in their names, and apart those named with a time later than
    /// <see cref="FutureTolerance"/> after <paramref name="now"/>, which are ignored.
    /// </summary>
    public (List<FileInfo> Own, List<FileInfo> Ahead) Own(DateTimeOffset now)
    {
        var own = new DirectoryInfo(Directory).EnumerateFiles("*" + BackupCipher.Extension, TopLevel).Where(f => Owns(f.Name)).ToList();
        bool Counts(FileInfo f) => TimeOf(f.Name) is { } at && at <= now + FutureTolerance;
        return (own.Where(Counts).OrderByDescending(f => f.Name, StringComparer.Ordinal).ToList(), own.Where(f => !Counts(f)).ToList());
    }

    /// <summary>Backups in the directory this installation did not write: another installation's, or downloaded ones.</summary>
    public int Others() =>
        new DirectoryInfo(Directory).EnumerateFiles("*" + BackupCipher.Extension, TopLevel).Count(f => !Owns(f.Name));

    /// <summary>This installation's <c>.partial</c> files: what a run that stopped half way left.</summary>
    public List<FileInfo> Leftovers() =>
        new DirectoryInfo(Directory).EnumerateFiles("*" + PartialSuffix, TopLevel).Where(f => _partial.IsMatch(f.Name)).ToList();

    /// <summary>Looks at the directory: whether it is there and writable, what it holds, and how much room is left.</summary>
    public BackupDirectoryReport Inspect(string? label, DateTimeOffset now)
    {
        BackupDirectoryReport Report(string state, string? detail, IReadOnlyList<BackupFileDto>? files = null, int others = 0, long? free = null) =>
            new(new BackupDestinationDto(Directory, label, state, detail, free), files ?? [], others);

        if (Absent() is { } absent)
            return Report(BackupDestinationStates.Missing, absent.Detail);
        List<BackupFileDto> files;
        int others;
        string? ahead = null;
        try
        {
            var (own, later) = Own(now);
            files = own.Select(f => new BackupFileDto(f.Name, f.Length, new DateTimeOffset(f.LastWriteTimeUtc, TimeSpan.Zero))).ToList();
            others = Others();
            if (later.Count > 0)
                ahead = $"{later.Count} files carry this installation's id with a time ahead of the server's clock. They are neither counted nor deleted.";
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return Report(BackupDestinationStates.Error, $"{Directory} cannot be read: {e.Message}");
        }

        long? free = null;
        try
        {
            free = new DriveInfo(Directory).AvailableFreeSpace;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
        }

        // A file made and deleted again: nothing is left behind, and its name is not a backup's.
        try
        {
            using var _ = new FileStream(Path.Combine(Directory, $".octopushy-write-check-{Guid.NewGuid():N}"), new FileStreamOptions
            {
                Mode = FileMode.CreateNew,
                Access = FileAccess.Write,
                Options = FileOptions.DeleteOnClose,
                UnixCreateMode = OperatingSystem.IsWindows() ? null : UnixFileMode.UserRead | UnixFileMode.UserWrite,
            });
        }
        catch (Exception e) when (IsNotWritable(e))
        {
            return Report(BackupDestinationStates.NotWritable, $"The server may not create files in {Directory}.", files, others, free);
        }
        catch (IOException e)
        {
            return Report(BackupDestinationStates.Error, $"Creating a file in {Directory} failed: {e.Message}", files, others, free);
        }

        return Report(BackupDestinationStates.Available, ahead, files, others, free);
    }

    /// <summary>EROFS: the file system is mounted read-only.</summary>
    private const int ReadOnlyFileSystem = 30;

    /// <summary>Whether creating a file failed because the directory refuses it, as opposed to an error of the file system.</summary>
    public static bool IsNotWritable(Exception e) =>
        e is UnauthorizedAccessException || e is IOException && OperatingSystem.IsLinux() && e.HResult == ReadOnlyFileSystem;
}

/// <summary>
/// Takes backups on the schedule <see cref="BackupSchedule"/> holds, into <see cref="BackupOptions.Directory"/>, and keeps the
/// newest <see cref="BackupSchedule.Keep"/> of this installation's. Also takes one when someone asks with Run now. Each is the
/// same export as a download. See docs/backups.md.
/// <para>
/// A run first looks at the directory, at most <see cref="InspectTimeout"/>. It then writes the export to a staging file in
/// the data directory, holding <see cref="BackupGate"/> for that alone, and only then copies it to the directory as a
/// <c>.partial</c> file, flushes it to disk and renames it. A share that hangs while it is written holds this run, never the
/// gate, so downloads go on.
/// </para>
/// </summary>
public sealed class ScheduledBackups(
    IServiceScopeFactory scopes,
    BackupGate gate,
    InstallationId installation,
    IOptions<OctopushyOptions> options,
    IHostApplicationLifetime lifetime,
    TimeProvider clock,
    ILogger<ScheduledBackups> logger) : BackgroundService
{
    /// <summary>The store key of the passphrase scheduled backups are encrypted with. No endpoint returns it.</summary>
    public const string PassphraseKey = "system/backups/passphrase";

    /// <summary>Who a backup the schedule took names as its author.</summary>
    public const string ScheduleUser = "schedule";

    public const string DefaultCron = "0 3 * * *";
    public const string DefaultTimezone = "UTC";
    public const int DefaultKeep = 14;
    public const int MinKeep = 1;
    public const int MaxKeep = 365;

    /// <summary>The longest schedule and time zone the table holds.</summary>
    public const int MaxCronLength = 100;

    public const int MaxTimezoneLength = 64;

    /// <summary>The schedule may not fall due more often than this: each backup derives its key and reads the whole database.</summary>
    public static readonly TimeSpan MinimumInterval = TimeSpan.FromHours(1);

    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(30);

    /// <summary>How long a look at the directory may take before the API says it did not answer, as a hung share may not.</summary>
    private static readonly TimeSpan InspectTimeout = TimeSpan.FromSeconds(5);

    private readonly Lock _inspectGate = new();
    private Task<BackupDirectoryReport>? _inspecting;
    private bool _started;
    private Task _runNow = Task.CompletedTask;

    /// <summary>One run of the schedule or Run now at a time, from the first look at the directory to the last file deleted.</summary>
    private readonly SemaphoreSlim _run = new(1, 1);

    /// <summary>Held while the schedule's settings are saved, so two first saves do not both add the row.</summary>
    public SemaphoreSlim SettingsLock { get; } = new(1, 1);

    /// <summary>Whether a backup is being written right now: by the schedule, Run now or a download.</summary>
    public bool Running => gate.Busy || _run.CurrentCount == 0;

    /// <summary>Where a run writes its export before it copies it to the directory. Only one run uses it at a time.</summary>
    private string StagingDirectory => Path.Combine(options.Value.DataDirectory, "backup-staging");

    /// <summary>The backup Run now started last, for tests to wait on.</summary>
    internal Task RunNowTask => _runNow;

    public BackupFiles Files => new(options.Value.Backups.Directory, installation.Value, options.Value.Backups.RequireMarker);

    /// <summary>Why a schedule cannot be used, or null: five cron fields that fall due, at most once an hour, in a known time zone.</summary>
    public static string? ScheduleProblem(string? cron, string timezone, DateTimeOffset now)
    {
        if (cron?.Length > MaxCronLength)
            return $"Write the schedule in at most {MaxCronLength} characters.";
        if (timezone.Length > MaxTimezoneLength)
            return "That is not a time zone; use an IANA name such as Europe/Madrid.";
        if (string.IsNullOrWhiteSpace(cron) || !GuestSchedules.IsCron(cron))
            return "Write the schedule as five cron fields, such as \"0 3 * * *\" for every day at 03:00.";
        if (!GuestSchedules.EverFires(cron))
            return "The schedule never falls due.";
        if (!GuestSchedules.IsZone(timezone))
            return $"{timezone} is not a time zone; use an IANA name such as Europe/Madrid.";
        var zone = GuestSchedules.ZoneOf(timezone);
        var end = now.AddDays(8);
        for (var at = GuestSchedules.Next(cron, zone, now); at is { } current && current < end;)
        {
            var next = GuestSchedules.Next(cron, zone, current);
            if (next - current < MinimumInterval)
                return "Take scheduled backups at most once an hour.";
            at = next;
        }

        return null;
    }

    /// <summary>When the schedule next falls due, or null when it is off.</summary>
    public static DateTimeOffset? NextRun(BackupSchedule schedule) =>
        schedule.Enabled ? GuestSchedules.Next(schedule.Cron, GuestSchedules.ZoneOf(schedule.Timezone), Since(schedule.ChangedAt, schedule.LastAttemptAt)) : null;

    private static DateTimeOffset Since(DateTimeOffset changedAt, DateTimeOffset? last) => last is { } at && at > changedAt ? at : changedAt;

    /// <summary>
    /// The time a backup is owed for, or null. Times before the settings last changed are never owed. On the server's first
    /// look, a backup is owed when the last one that succeeded is older than the newest time the schedule fell due, so a time
    /// missed while it was down is caught up once, never once for each. After that, each time is owed once, whether its
    /// backup succeeds or not.
    /// </summary>
    internal static DateTimeOffset? Due(BackupSchedule schedule, bool starting, DateTimeOffset now)
    {
        var zone = GuestSchedules.ZoneOf(schedule.Timezone);
        if (starting)
            return GuestSchedules.Latest(schedule.Cron, zone, Since(schedule.ChangedAt, schedule.LastSuccessAt), now);
        return GuestSchedules.Next(schedule.Cron, zone, Since(schedule.ChangedAt, schedule.LastAttemptAt)) is { } next && next <= now ? next : null;
    }

    /// <summary>
    /// One look at the schedule: takes the backup that is owed, if one is. While Run now is under way it takes none, and the
    /// time stays owed for the next look; while a download is written, it waits for it before its own export.
    /// </summary>
    public async Task TickAsync(CancellationToken ct)
    {
        BackupSchedule? schedule;
        await using (var scope = scopes.CreateAsyncScope())
            schedule = await scope.ServiceProvider.GetRequiredService<OctopushyDb>().BackupSchedules.AsNoTracking().FirstOrDefaultAsync(ct);
        if (schedule is not { Enabled: true } || Due(schedule, !_started, clock.GetUtcNow()) is null)
        {
            _started = true;
            return;
        }

        if (!_run.Wait(0))
        {
            logger.LogInformation("A scheduled backup is owed, but another is being taken; it is taken at the next look.");
            return;
        }

        _started = true;
        try
        {
            await RunAsync(ScheduleUser, person: false, ct);
        }
        finally
        {
            _run.Release();
        }
    }

    /// <summary>Starts a backup now, as the schedule would take it; false while another backup is being written.</summary>
    public bool TryStartNow(string user)
    {
        if (gate.Busy || !_run.Wait(0))
            return false;
        _runNow = Task.Run(async () =>
        {
            try
            {
                await RunAsync(user, person: true, lifetime.ApplicationStopping);
            }
            catch (Exception e) when (e is not OperationCanceledException || !lifetime.ApplicationStopping.IsCancellationRequested)
            {
                logger.LogError(e, "The backup {User} started could not be taken.", user);
            }
            finally
            {
                _run.Release();
            }
        });
        return true;
    }

    /// <summary>
    /// Looks at the directory, at most <see cref="InspectTimeout"/>. A look still under way is shared, so a share that hangs
    /// holds one thread, not one for each request.
    /// </summary>
    public async Task<BackupDirectoryReport> InspectAsync(CancellationToken ct)
    {
        var files = Files;
        // Display text only, never read. An unset variable of the Compose file reaches the server as an empty one.
        var label = string.IsNullOrWhiteSpace(options.Value.Backups.DestinationLabel) ? null : options.Value.Backups.DestinationLabel;
        Task<BackupDirectoryReport> inspecting;
        lock (_inspectGate)
        {
            if (_inspecting is null || _inspecting.IsCompleted)
                _inspecting = Task.Run(() => files.Inspect(label, clock.GetUtcNow()), CancellationToken.None);
            inspecting = _inspecting;
        }

        try
        {
            return await inspecting.WaitAsync(InspectTimeout, ct);
        }
        catch (TimeoutException)
        {
            return new BackupDirectoryReport(new BackupDestinationDto(files.Directory, label, BackupDestinationStates.Error,
                $"{files.Directory} did not answer within {InspectTimeout.TotalSeconds:0} seconds. Is the share up?", null), [], 0);
        }
    }

    /// <summary>Whether a passphrase is stored for scheduled backups: its key has an active version.</summary>
    public static Task<bool> PassphraseSetAsync(OctopushyDb db, CancellationToken ct) =>
        db.StoreEntries.AnyAsync(e => e.Key == PassphraseKey && db.StoreVersions.Any(v =>
            v.Key == e.Key && v.Version == e.CurrentVersion && v.RevokedAt == null && v.ActivatedAt != null), ct);

    /// <summary>
    /// Takes one backup into the directory and records how it went, a failure of any kind but the server stopping included.
    /// The caller holds <see cref="_run"/>. A backup a person started is told as <c>backup-created</c> once it is written.
    /// </summary>
    private async Task RunAsync(string createdBy, bool person, CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<OctopushyDb>();
        var schedule = await db.BackupSchedules.AsNoTracking().FirstOrDefaultAsync(ct);
        if (schedule is null)
            return;
        var now = clock.GetUtcNow();
        await db.BackupSchedules.ExecuteUpdateAsync(s => s.SetProperty(x => x.LastAttemptAt, now), ct);

        string name;
        try
        {
            name = await WriteAsync(scope.ServiceProvider, schedule, createdBy, now, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            string code, detail;
            if (e is FailedException failed)
            {
                (code, detail) = (failed.Code, Changes.ChangeComposer.Truncate(failed.Message, 300));
                logger.LogError("A backup failed ({Code}): {Detail}", code, detail);
            }
            else
            {
                // What the exception says is not recorded: it may quote what it was reading. The log has it.
                (code, detail) = (BackupScheduleFailures.Unexpected, $"An unexpected {e.GetType().Name} stopped the backup. The server's log has the details.");
                logger.LogError(e, "A backup failed unexpectedly.");
            }

            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
            await db.BackupSchedules.ExecuteUpdateAsync(s => s
                .SetProperty(x => x.LastFailureAt, now)
                .SetProperty(x => x.LastFailureCode, code)
                .SetProperty(x => x.LastFailureDetail, detail)
                .SetProperty(x => x.ConsecutiveFailures, x => x.ConsecutiveFailures + 1), CancellationToken.None);
            NotificationHub.BackupFailed(db, code, detail, scheduled: !person, now);
            await db.SaveChangesAsync(CancellationToken.None);
            await transaction.CommitAsync(CancellationToken.None);
            return;
        }

        await using (var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None))
        {
            await db.BackupSchedules.ExecuteUpdateAsync(s => s
                .SetProperty(x => x.LastSuccessAt, now)
                .SetProperty(x => x.LastSuccessFile, name)
                .SetProperty(x => x.ConsecutiveFailures, 0), CancellationToken.None);
            if (person)
                NotificationHub.BackupCreated(db, createdBy, schedule.IncludeSecrets, now);
            await db.SaveChangesAsync(CancellationToken.None);
            await transaction.CommitAsync(CancellationToken.None);
        }

        logger.LogInformation("{User} took the backup {File} {Secrets} secrets.", createdBy, name, schedule.IncludeSecrets ? "with" : "without");
    }

    private sealed class FailedException(string code, string message, Exception? inner = null) : Exception(message, inner)
    {
        public string Code { get; } = code;
    }

    /// <summary>
    /// Looks at the directory, exports to the staging directory under the gate, copies the export to the directory as
    /// <c>.partial</c>, flushes and renames it, then deletes this installation's oldest beyond what is kept.
    /// </summary>
    private async Task<string> WriteAsync(IServiceProvider services, BackupSchedule schedule, string createdBy, DateTimeOffset now, CancellationToken ct)
    {
        var passphrase = (await services.GetRequiredService<VariableStore>().GetAsync(PassphraseKey, ct))?.Value
            ?? throw new FailedException(BackupScheduleFailures.NoPassphrase, "No passphrase is stored for scheduled backups. Set one with the schedule.");
        var files = Files;
        var directory = files.Directory;

        // Before anything is exported, and only looking: without the share there is nothing to write to, and a share that
        // hangs fails the run here. A look that hangs is left behind; it changes nothing.
        (string Code, string Detail)? absent;
        try
        {
            absent = await Task.Run(files.Absent, CancellationToken.None).WaitAsync(InspectTimeout, ct);
        }
        catch (TimeoutException)
        {
            throw new FailedException(BackupScheduleFailures.NotResponding,
                $"{directory} did not answer within {InspectTimeout.TotalSeconds:0} seconds. Is the share up?");
        }

        if (absent is { } missing)
            throw new FailedException(missing.Code, missing.Detail);

        var name = files.NameFor(now);
        var staged = await ExportAsync(services, schedule, passphrase, createdBy, name, ct);
        var partial = Path.Combine(directory, name + BackupFiles.PartialSuffix);
        try
        {
            RemoveLeftovers(files);
            FileStream output;
            try
            {
                output = new FileStream(partial, new FileStreamOptions
                {
                    Mode = FileMode.CreateNew,
                    Access = FileAccess.Write,
                    UnixCreateMode = OperatingSystem.IsWindows() ? null : UnixFileMode.UserRead | UnixFileMode.UserWrite,
                });
            }
            catch (Exception e) when (BackupFiles.IsNotWritable(e))
            {
                throw new FailedException(BackupScheduleFailures.NotWritable, $"The server may not create files in {directory}.", e);
            }

            await using (output)
            {
                await using (var input = File.OpenRead(staged))
                    await input.CopyToAsync(output, ct);
                await output.FlushAsync(ct);
                output.Flush(flushToDisk: true);
            }

            File.Move(partial, Path.Combine(directory, name));
            SyncDirectory(directory);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new FailedException(BackupScheduleFailures.WriteFailed, $"Writing {name} failed: {e.Message}", e);
        }
        finally
        {
            Delete(partial);
            Delete(staged);
        }

        Prune(files, schedule.Keep, name, now);
        return name;
    }

    /// <summary>
    /// Writes the export to the staging directory, holding the gate only for that: one export at a time, and nothing on the
    /// share can hold the gate. Returns the staged file.
    /// </summary>
    private async Task<string> ExportAsync(IServiceProvider services, BackupSchedule schedule, string passphrase, string createdBy, string name,
        CancellationToken ct)
    {
        var staging = StagingDirectory;
        var staged = Path.Combine(staging, name);
        try
        {
            Directory.CreateDirectory(staging, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            // Only one run at a time uses it, so whatever is there is left by a run that stopped.
            foreach (var leftover in Directory.EnumerateFiles(staging))
                File.Delete(leftover);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new FailedException(BackupScheduleFailures.WriteFailed, $"The staging directory {staging} could not be prepared: {e.Message}", e);
        }

        await gate.WaitAsync(ct);
        try
        {
            await using var output = new FileStream(staged, new FileStreamOptions
            {
                Mode = FileMode.CreateNew,
                Access = FileAccess.Write,
                UnixCreateMode = OperatingSystem.IsWindows() ? null : UnixFileMode.UserRead | UnixFileMode.UserWrite,
            });
            try
            {
                await services.GetRequiredService<SystemBackups>().ExportAsync(output, passphrase, schedule.IncludeSecrets, createdBy, ct, notify: false);
            }
            catch (Exception e) when (e is not (IOException or UnauthorizedAccessException or OperationCanceledException))
            {
                // What the exception says is not recorded: it may quote what it was reading. The log has it.
                logger.LogError(e, "Reading a backup from the database failed.");
                throw new FailedException(BackupScheduleFailures.ExportFailed,
                    $"Reading the backup from the database failed ({e.GetType().Name}). The server's log has the details.", e);
            }

            await output.FlushAsync(ct);
            return staged;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Delete(staged);
            throw new FailedException(BackupScheduleFailures.WriteFailed, $"Staging the backup in {staging} failed: {e.Message}", e);
        }
        catch
        {
            Delete(staged);
            throw;
        }
        finally
        {
            gate.Release();
        }
    }

    private void RemoveLeftovers(BackupFiles files)
    {
        foreach (var leftover in files.Leftovers())
            Delete(leftover.FullName);
    }

    /// <summary>
    /// Deletes this installation's backups beyond the newest <paramref name="keep"/>, oldest first, the one just written always
    /// kept and counted. Names dated ahead of the clock are neither counted nor deleted. Nothing else is touched.
    /// </summary>
    private void Prune(BackupFiles files, int keep, string written, DateTimeOffset now)
    {
        try
        {
            var (own, ahead) = files.Own(now);
            if (ahead.Count > 0)
                logger.LogWarning("{Count} files in the backup directory carry this installation's id with a time ahead of the clock; they are neither counted nor deleted: {Files}",
                    ahead.Count, string.Join(", ", ahead.Select(f => f.Name)));
            foreach (var old in own.Where(f => f.Name != written).Skip(Math.Max(keep, MinKeep) - 1).Reverse())
                Delete(old.FullName);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("The backup directory could not be listed to delete old backups: {Reason}", e.Message);
        }
    }

    private void Delete(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("{File} could not be deleted: {Reason}", path, e.Message);
        }
    }

    /// <summary>Makes the rename durable: the directory's entry is flushed too. Only on Linux; elsewhere, or where it fails, it is skipped.</summary>
    private static void SyncDirectory(string directory)
    {
        if (!OperatingSystem.IsLinux())
            return;
        var fd = Open(directory, OpenReadOnly | OpenCloseOnExec);
        if (fd < 0)
            return;
        _ = Fsync(fd);
        _ = Close(fd);
    }

    private const int OpenReadOnly = 0;
    private const int OpenCloseOnExec = 0x80000;

    // .NET opens no directory as a file, so the directory's own descriptor comes from libc. The path is marshalled as UTF-8 on Unix.
    [DllImport("libc", EntryPoint = "open")]
    private static extern int Open(string path, int flags);

    [DllImport("libc", EntryPoint = "fsync")]
    private static extern int Fsync(int fd);

    [DllImport("libc", EntryPoint = "close")]
    private static extern int Close(int fd);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await TickAsync(stoppingToken);
            }
            catch (Exception e) when (e is not OperationCanceledException || !stoppingToken.IsCancellationRequested)
            {
                logger.LogError(e, "Looking at the backup schedule failed; it will look again.");
            }

            try
            {
                await Task.Delay(Tick, clock, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }
}

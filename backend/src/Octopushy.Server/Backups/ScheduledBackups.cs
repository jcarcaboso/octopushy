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

    /// <summary>
    /// The destination is an S3 bucket and no secret key is stored for it, as after restoring a backup without secrets, or its
    /// settings are incomplete.
    /// </summary>
    public const string NoCredentials = "no-credentials";

    /// <summary>
    /// The S3 endpoint refused the credentials or the request: an unknown access key, a secret key that does not match it, or a
    /// policy that does not allow what was asked.
    /// </summary>
    public const string AuthFailed = "auth-failed";

    /// <summary>The S3 endpoint answered that the bucket does not exist.</summary>
    public const string BucketMissing = "bucket-missing";

    /// <summary>
    /// The S3 endpoint could not be reached: its name does not resolve, nothing answers on its port, or TLS failed, a certificate
    /// that does not match the pin included. The detail says which.
    /// </summary>
    public const string Unreachable = "unreachable";

    /// <summary>Any other error the S3 endpoint answered with, or a connection that broke while the backup was sent.</summary>
    public const string UploadFailed = "upload-failed";

    public static string Describe(string code) => code switch
    {
        DirectoryMissing => "the directory is missing",
        NotMounted => "the share is not mounted",
        NotWritable => "the directory is not writable",
        NoPassphrase => "no passphrase is stored",
        WriteFailed => "the file could not be written",
        ExportFailed => "the backup could not be read from the database",
        NotResponding => "the destination did not answer",
        Unexpected => "an unexpected error",
        NoCredentials => "no S3 secret key is stored",
        AuthFailed => "the S3 endpoint refused the credentials",
        BucketMissing => "the bucket does not exist",
        Unreachable => "the S3 endpoint cannot be reached",
        UploadFailed => "the upload failed",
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

/// <summary>A scheduled backup at the destination: its name, size and when it was written.</summary>
public sealed record BackupFileDto(string Name, long Size, DateTimeOffset ModifiedAt);

/// <summary>Where scheduled backups go, and how it answered just now.</summary>
/// <param name="Kind">One of <see cref="BackupDestinationKinds"/>: <c>directory</c> or <c>s3</c>.</param>
/// <param name="Location">What to show for it: the directory's path, or <c>s3://&lt;bucket&gt;/&lt;prefix&gt;</c>.</param>
/// <param name="Directory">The directory, for the <c>directory</c> kind; null for <c>s3</c>.</param>
/// <param name="Endpoint">The S3 endpoint's URL, <c>scheme://host[:port]</c>, for the <c>s3</c> kind; null for <c>directory</c>.</param>
/// <param name="Label">What the deployment calls the directory, such as <c>nfs nas.home.arpa:/export/octopushy</c>; null for <c>s3</c>.</param>
/// <param name="State">One of <see cref="BackupDestinationStates"/>.</param>
/// <param name="Detail">Why it is not <c>available</c>, or a warning when it is; null when there is nothing to say.</param>
/// <param name="FreeBytes">Room left in the directory; null for <c>s3</c> and when it cannot be read.</param>
public sealed record BackupDestinationDto(
    string Kind,
    string Location,
    string? Directory,
    string? Endpoint,
    string? Label,
    string State,
    string? Detail,
    long? FreeBytes);

/// <summary>The destination as one look at it saw it: its state, this installation's backups newest first, and how many other backups it holds.</summary>
public sealed record BackupDestinationReport(BackupDestinationDto Destination, IReadOnlyList<BackupFileDto> Files, int OtherFiles);

/// <summary>
/// The names of this installation's scheduled backups, wherever they are kept:
/// <c>octopushy-&lt;installation id&gt;-&lt;UTC yyyyMMdd-HHmmss&gt;.opyb</c>. Retention reads them the same way in a directory and in
/// a bucket, and deletes nothing else.
/// </summary>
public sealed class BackupNames
{
    private readonly Regex _own;

    public BackupNames(string installationId)
    {
        InstallationId = installationId;
        _own = new Regex($"^{Stem(installationId)}$", RegexOptions.CultureInvariant);
    }

    /// <summary>The pattern of one of the installation's names, without anchors or what follows it.</summary>
    internal static string Stem(string installationId) =>
        $"octopushy-{Regex.Escape(installationId)}-[0-9]{{8}}-[0-9]{{6}}{Regex.Escape(BackupCipher.Extension)}";

    public string InstallationId { get; }

    public string NameFor(DateTimeOffset at) => $"octopushy-{InstallationId}-{at.UtcDateTime:yyyyMMdd-HHmmss}{BackupCipher.Extension}";

    public bool Owns(string name) => _own.IsMatch(name);

    /// <summary>Whether a name is a backup's at all, this installation's or not.</summary>
    public static bool IsBackup(string name) => name.EndsWith(BackupCipher.Extension, StringComparison.Ordinal);

    /// <summary>
    /// How far after now a name's time may be and still count: a little for clocks that differ. A backup dated later is ignored,
    /// neither counted nor deleted, so one planted at the destination or written by a clock that ran ahead never pushes a new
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

    /// <summary>
    /// This installation's backups among <paramref name="items"/>, newest first by the time in their names, and apart those
    /// named with a time later than <see cref="FutureTolerance"/> after <paramref name="now"/>, which are ignored.
    /// </summary>
    public (List<T> Own, List<T> Ahead) Sort<T>(IEnumerable<T> items, Func<T, string> name, DateTimeOffset now)
    {
        var own = items.Where(i => Owns(name(i))).ToList();
        bool Counts(T i) => TimeOf(name(i)) is { } at && at <= now + FutureTolerance;
        return (own.Where(Counts).OrderByDescending(name, StringComparer.Ordinal).ToList(), own.Where(i => !Counts(i)).ToList());
    }

    /// <summary>
    /// What retention deletes, oldest first: this installation's backups beyond the newest <paramref name="keep"/>, from
    /// <paramref name="ownNewestFirst"/> as <see cref="Sort"/> gives them, the one just written always kept and counted.
    /// </summary>
    public static List<T> Expired<T>(IReadOnlyList<T> ownNewestFirst, Func<T, string> name, string written, int keep) =>
        ownNewestFirst.Where(i => name(i) != written).Skip(Math.Max(keep, ScheduledBackups.MinKeep) - 1).Reverse().ToList();
}

/// <summary>
/// This installation's files in the backup directory, named as <see cref="BackupNames"/> says, and the <c>.partial</c> file
/// each is written as first. Nothing else in the directory is touched.
/// </summary>
public sealed class BackupFiles
{
    private readonly Regex _partial;

    public BackupFiles(string directory, string installationId, bool requireMarker = false)
    {
        Directory = directory;
        Names = new BackupNames(installationId);
        RequireMarker = requireMarker;
        _partial = new Regex($"^{BackupNames.Stem(installationId)}{Regex.Escape(PartialSuffix)}$", RegexOptions.CultureInvariant);
    }

    public const string PartialSuffix = ".partial";

    /// <summary>
    /// The file the deployment puts on the share itself. When it is required and absent, the share is not mounted and the
    /// directory is the folder beneath it: nothing is written there. Never deleted or written by the server.
    /// </summary>
    public const string MarkerName = ".octopushy-backup-destination";

    /// <summary>Whether the directory counts as the destination only while <see cref="MarkerName"/> is in it.</summary>
    public bool RequireMarker { get; }

    public BackupNames Names { get; }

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

    public string InstallationId => Names.InstallationId;

    public string NameFor(DateTimeOffset at) => Names.NameFor(at);

    public bool Owns(string name) => Names.Owns(name);

    private static readonly EnumerationOptions TopLevel = new() { RecurseSubdirectories = false, IgnoreInaccessible = true, MatchType = MatchType.Simple };

    /// <summary>
    /// This installation's backups, newest first by the time in their names, and apart those named with a time later than
    /// <see cref="BackupNames.FutureTolerance"/> after <paramref name="now"/>, which are ignored.
    /// </summary>
    public (List<FileInfo> Own, List<FileInfo> Ahead) Own(DateTimeOffset now) =>
        Names.Sort(new DirectoryInfo(Directory).EnumerateFiles("*" + BackupCipher.Extension, TopLevel), f => f.Name, now);

    /// <summary>Backups in the directory this installation did not write: another installation's, or downloaded ones.</summary>
    public int Others() =>
        new DirectoryInfo(Directory).EnumerateFiles("*" + BackupCipher.Extension, TopLevel).Count(f => !Owns(f.Name));

    /// <summary>This installation's <c>.partial</c> files: what a run that stopped half way left.</summary>
    public List<FileInfo> Leftovers() =>
        new DirectoryInfo(Directory).EnumerateFiles("*" + PartialSuffix, TopLevel).Where(f => _partial.IsMatch(f.Name)).ToList();

    /// <summary>The directory as the API shows it.</summary>
    public BackupDestinationDto Describe(string? label, string state, string? detail, long? free = null) =>
        new(BackupDestinationKinds.Directory, Directory, Directory, null, label, state, detail, free);

    /// <summary>What the API says of backups of this installation's id dated ahead of the server's clock.</summary>
    internal static string AheadDetail(int count, string what) =>
        $"{count} {what} carry this installation's id with a time ahead of the server's clock. They are neither counted nor deleted.";

    /// <summary>Looks at the directory: whether it is there and writable, what it holds, and how much room is left.</summary>
    public BackupDestinationReport Inspect(string? label, DateTimeOffset now)
    {
        BackupDestinationReport Report(string state, string? detail, IReadOnlyList<BackupFileDto>? files = null, int others = 0, long? free = null) =>
            new(Describe(label, state, detail, free), files ?? [], others);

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
                ahead = AheadDetail(later.Count, "files");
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
/// Takes backups on the schedule <see cref="BackupSchedule"/> holds, into its destination, <see cref="BackupOptions.Directory"/>
/// or an S3 bucket, and keeps the newest <see cref="BackupSchedule.Keep"/> of this installation's. Also takes one when someone
/// asks with Run now. Each is the same export as a download. See docs/backups.md.
/// <para>
/// A run first looks at the destination, at most <see cref="InspectTimeout"/>. It then writes the export to a staging file in
/// the data directory, holding <see cref="BackupGate"/> for that alone, and only then hands it to the destination: the
/// directory copies it as a <c>.partial</c> file, flushes it to disk and renames it; a bucket takes it in one or more
/// requests. A destination that hangs while it is written holds this run, never the gate, so downloads go on.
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

    /// <summary>The store key of the S3 secret key the schedule's bucket is written with. No endpoint returns it.</summary>
    public const string S3SecretKeyKey = "system/backups/s3-secret-key";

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

    /// <summary>How long a look at the destination may take before the API says it did not answer, as a hung share may not.</summary>
    private static readonly TimeSpan InspectTimeout = TimeSpan.FromSeconds(5);

    /// <summary>How long a look at a bucket goes on after nobody waits for it any more, before its request is dropped.</summary>
    internal static readonly TimeSpan InspectAbandon = TimeSpan.FromSeconds(30);

    private readonly Lock _inspectGate = new();
    private (string Key, Task<BackupDestinationReport> Task)? _inspecting;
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

    /// <summary>A backup up to this size goes to a bucket in one request, a larger one in parts. Tests lower it.</summary>
    internal long S3MultipartThreshold { get; set; } = S3Destination.DefaultMultipartThreshold;

    /// <summary>The size of each part of a backup sent to a bucket in parts. Tests lower it.</summary>
    internal long S3PartSize { get; set; } = S3Destination.DefaultPartSize;

    /// <summary>
    /// Where the schedule's backups go. A bucket's secret key is read from the store here; without it, the destination fails
    /// with <see cref="BackupScheduleFailures.NoCredentials"/>. The caller disposes it.
    /// </summary>
    private async Task<IBackupDestination> DestinationAsync(BackupSchedule? schedule, CancellationToken ct)
    {
        if (schedule is { Destination: BackupDestinationKinds.S3 } && BackupS3Settings.From(schedule) is { } s3)
        {
            string? secret;
            await using (var scope = scopes.CreateAsyncScope())
                secret = (await scope.ServiceProvider.GetRequiredService<VariableStore>().GetAsync(S3SecretKeyKey, ct))?.Value;
            return new S3Destination(s3, secret, Files.Names, logger, S3MultipartThreshold, S3PartSize);
        }

        // Display text only, never read. An unset variable of the Compose file reaches the server as an empty one.
        var label = string.IsNullOrWhiteSpace(options.Value.Backups.DestinationLabel) ? null : options.Value.Backups.DestinationLabel;
        return new DirectoryDestination(Files, label, logger);
    }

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

    /// <summary>Looks at the schedule's destination, as <see cref="InspectAsync(BackupSchedule?, CancellationToken)"/> does.</summary>
    public async Task<BackupDestinationReport> InspectAsync(CancellationToken ct)
    {
        BackupSchedule? schedule;
        await using (var scope = scopes.CreateAsyncScope())
            schedule = await scope.ServiceProvider.GetRequiredService<OctopushyDb>().BackupSchedules.AsNoTracking().FirstOrDefaultAsync(ct);
        return await InspectAsync(schedule, ct);
    }

    /// <summary>
    /// Looks at the destination, at most <see cref="InspectTimeout"/>. A look still under way at the same destination is
    /// shared, so a share that hangs holds one thread, not one for each request.
    /// </summary>
    public async Task<BackupDestinationReport> InspectAsync(BackupSchedule? schedule, CancellationToken ct)
    {
        var destination = await DestinationAsync(schedule, ct);
        var started = false;
        Task<BackupDestinationReport> inspecting;
        lock (_inspectGate)
        {
            if (_inspecting is not { } current || current.Task.IsCompleted || current.Key != destination.Key)
            {
                // The look owns the destination from here: this request may stop waiting for it.
                var looking = destination;
                _inspecting = (looking.Key, Task.Run(async () =>
                {
                    using (looking)
                    {
                        using var abandon = new CancellationTokenSource(InspectAbandon);
                        return await looking.InspectAsync(clock.GetUtcNow(), abandon.Token);
                    }
                }, CancellationToken.None));
                started = true;
            }

            inspecting = _inspecting.Value.Task;
        }

        // Describing it reads only its settings, so it may be used once disposed.
        if (!started)
            destination.Dispose();

        try
        {
            return await inspecting.WaitAsync(InspectTimeout, ct);
        }
        catch (TimeoutException)
        {
            return new BackupDestinationReport(destination.Describe(BackupDestinationStates.Error, destination.Unanswered(InspectTimeout)), [], 0);
        }
    }

    /// <summary>Whether a passphrase is stored for scheduled backups: its key has an active version.</summary>
    public static Task<bool> PassphraseSetAsync(OctopushyDb db, CancellationToken ct) => StoredAsync(db, PassphraseKey, ct);

    /// <summary>Whether a secret key is stored for the schedule's bucket: its key has an active version.</summary>
    public static Task<bool> S3SecretKeySetAsync(OctopushyDb db, CancellationToken ct) => StoredAsync(db, S3SecretKeyKey, ct);

    private static Task<bool> StoredAsync(OctopushyDb db, string key, CancellationToken ct) =>
        db.StoreEntries.AnyAsync(e => e.Key == key && db.StoreVersions.Any(v =>
            v.Key == e.Key && v.Version == e.CurrentVersion && v.RevokedAt == null && v.ActivatedAt != null), ct);

    /// <summary>
    /// Takes one backup into the destination and records how it went, a failure of any kind but the server stopping included.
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
        string? pruneWarning;
        try
        {
            (name, pruneWarning) = await WriteAsync(scope.ServiceProvider, schedule, createdBy, now, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            string code, detail;
            if (e is BackupFailedException failed)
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
                .SetProperty(x => x.LastPruneWarning, pruneWarning == null ? null : Changes.ChangeComposer.Truncate(pruneWarning, 300))
                .SetProperty(x => x.ConsecutiveFailures, 0), CancellationToken.None);
            if (person)
                NotificationHub.BackupCreated(db, createdBy, schedule.IncludeSecrets, now);
            await db.SaveChangesAsync(CancellationToken.None);
            await transaction.CommitAsync(CancellationToken.None);
        }

        logger.LogInformation("{User} took the backup {File} {Secrets} secrets.", createdBy, name, schedule.IncludeSecrets ? "with" : "without");
    }

    /// <summary>
    /// Looks at the destination, exports to the staging directory under the gate, hands the export to the destination, then
    /// deletes this installation's oldest beyond what is kept. Returns the backup's name and what retention could not delete.
    /// </summary>
    private async Task<(string Name, string? PruneWarning)> WriteAsync(IServiceProvider services, BackupSchedule schedule, string createdBy,
        DateTimeOffset now, CancellationToken ct)
    {
        var passphrase = (await services.GetRequiredService<VariableStore>().GetAsync(PassphraseKey, ct))?.Value
            ?? throw new BackupFailedException(BackupScheduleFailures.NoPassphrase, "No passphrase is stored for scheduled backups. Set one with the schedule.");
        // Never the directory in its place: a bucket without its settings, as after a hand-edited restore, fails the run.
        if (schedule.Destination == BackupDestinationKinds.S3 && BackupS3Settings.From(schedule) is null)
            throw new BackupFailedException(BackupScheduleFailures.NoCredentials, "The bucket's settings are incomplete. Save them again with the schedule.");
        using var destination = await DestinationAsync(schedule, ct);

        // Before anything is exported, and only looking: without the destination there is nothing to write to, and one that
        // hangs fails the run here. A look at a directory that hangs is left behind; it changes nothing.
        using (var looking = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            looking.CancelAfter(InspectTimeout);
            try
            {
                await destination.CheckAsync(looking.Token).WaitAsync(InspectTimeout, ct);
            }
            catch (Exception e) when (e is TimeoutException || e is OperationCanceledException && !ct.IsCancellationRequested)
            {
                throw new BackupFailedException(BackupScheduleFailures.NotResponding, destination.Unanswered(InspectTimeout));
            }
        }

        var name = Files.NameFor(now);
        var staged = await ExportAsync(services, schedule, passphrase, createdBy, name, ct);
        try
        {
            await destination.WriteAsync(staged, name, ct);
        }
        finally
        {
            Delete(staged);
        }

        return (name, await destination.PruneAsync(schedule.Keep, name, now, ct));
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
            throw new BackupFailedException(BackupScheduleFailures.WriteFailed, $"The staging directory {staging} could not be prepared: {e.Message}", e);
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
                throw new BackupFailedException(BackupScheduleFailures.ExportFailed,
                    $"Reading the backup from the database failed ({e.GetType().Name}). The server's log has the details.", e);
            }

            await output.FlushAsync(ct);
            return staged;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Delete(staged);
            throw new BackupFailedException(BackupScheduleFailures.WriteFailed, $"Staging the backup in {staging} failed: {e.Message}", e);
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

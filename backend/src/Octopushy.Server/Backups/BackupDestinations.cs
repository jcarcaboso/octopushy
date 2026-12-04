using System.Runtime.InteropServices;

namespace Octopushy.Server.Backups;

/// <summary>Where scheduled backups go, as <see cref="Data.BackupSchedule.Destination"/> and the API say it. One at a time.</summary>
public static class BackupDestinationKinds
{
    /// <summary><see cref="Options.BackupOptions.Directory"/>, a share the host mounts and binds into the container. The default.</summary>
    public const string Directory = "directory";

    /// <summary>A bucket of an S3-compatible object store, set in the web interface.</summary>
    public const string S3 = "s3";

    public static bool IsKnown(string kind) => kind is Directory or S3;
}

/// <summary>A scheduled backup failed with one of <see cref="BackupScheduleFailures"/>. Its message is the detail recorded and told.</summary>
internal sealed class BackupFailedException(string code, string message, Exception? inner = null) : Exception(message, inner)
{
    public string Code { get; } = code;
}

/// <summary>
/// Where a scheduled backup is written: a directory or an S3 bucket. <see cref="ScheduledBackups"/> exports to a staging file,
/// then asks the destination to look, to take the staged file, and to delete this installation's oldest backups. Each throws
/// <see cref="BackupFailedException"/> with a code of <see cref="BackupScheduleFailures"/> for a failure it knows.
/// </summary>
internal interface IBackupDestination : IDisposable
{
    /// <summary>What the destination is, so a look still under way is shared only by requests for the same destination.</summary>
    string Key { get; }

    /// <summary>The destination as the API shows it, in <paramref name="state"/>.</summary>
    BackupDestinationDto Describe(string state, string? detail);

    /// <summary>What the API and a failure say when the destination did not answer in <paramref name="timeout"/>.</summary>
    string Unanswered(TimeSpan timeout);

    /// <summary>Looks at the destination without writing to it. Never throws for a failure of the destination: the report says it.</summary>
    Task<BackupDestinationReport> InspectAsync(DateTimeOffset now, CancellationToken ct);

    /// <summary>Before anything is exported: whether there is anywhere to write to. Changes nothing.</summary>
    Task CheckAsync(CancellationToken ct);

    /// <summary>Copies the staged backup to the destination as <paramref name="name"/>. Leaves nothing half written behind.</summary>
    Task WriteAsync(string staged, string name, CancellationToken ct);

    /// <summary>
    /// Deletes this installation's backups beyond the newest <paramref name="keep"/>, as <see cref="BackupNames.Expired{T}"/> picks
    /// them. A delete that fails never fails the backup: the warning returned says what was left, or null when nothing was.
    /// </summary>
    Task<string?> PruneAsync(int keep, string written, DateTimeOffset now, CancellationToken ct);
}

/// <summary>
/// The directory in <see cref="Options.BackupOptions.Directory"/>. A backup is copied there as <c>.partial</c>, flushed to disk
/// and renamed, and then the directory itself is flushed. See docs/backups.md.
/// </summary>
internal sealed class DirectoryDestination(BackupFiles files, string? label, ILogger logger) : IBackupDestination
{
    public string Key => $"{BackupDestinationKinds.Directory}\n{files.Directory}\n{files.RequireMarker}\n{label}";

    public BackupDestinationDto Describe(string state, string? detail) => files.Describe(label, state, detail);

    public string Unanswered(TimeSpan timeout) => $"{files.Directory} did not answer within {timeout.TotalSeconds:0} seconds. Is the share up?";

    public Task<BackupDestinationReport> InspectAsync(DateTimeOffset now, CancellationToken ct) => Task.FromResult(files.Inspect(label, now));

    // Only looking: a look that hangs is left behind, and changes nothing.
    public Task CheckAsync(CancellationToken ct) => Task.Run(() =>
    {
        if (files.Absent() is { } missing)
            throw new BackupFailedException(missing.Code, missing.Detail);
    }, CancellationToken.None);

    public async Task WriteAsync(string staged, string name, CancellationToken ct)
    {
        var directory = files.Directory;
        var partial = Path.Combine(directory, name + BackupFiles.PartialSuffix);
        try
        {
            foreach (var leftover in files.Leftovers())
                TryDelete(leftover.FullName);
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
                throw new BackupFailedException(BackupScheduleFailures.NotWritable, $"The server may not create files in {directory}.", e);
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
            throw new BackupFailedException(BackupScheduleFailures.WriteFailed, $"Writing {name} failed: {e.Message}", e);
        }
        finally
        {
            TryDelete(partial);
        }
    }

    public Task<string?> PruneAsync(int keep, string written, DateTimeOffset now, CancellationToken ct)
    {
        try
        {
            var (own, ahead) = files.Own(now);
            if (ahead.Count > 0)
                logger.LogWarning("{Count} files in the backup directory carry this installation's id with a time ahead of the clock; they are neither counted nor deleted: {Files}",
                    ahead.Count, string.Join(", ", ahead.Select(f => f.Name)));
            var kept = BackupNames.Expired(own, f => f.Name, written, keep).Where(old => !TryDelete(old.FullName)).Select(f => f.Name).ToList();
            return Task.FromResult(kept.Count == 0 ? null : $"{kept.Count} old backups could not be deleted: {string.Join(", ", kept)}. The server's log says why.");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("The backup directory could not be listed to delete old backups: {Reason}", e.Message);
            return Task.FromResult<string?>("The directory could not be listed to delete old backups. The server's log says why.");
        }
    }

    private bool TryDelete(string path)
    {
        try
        {
            File.Delete(path);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("{File} could not be deleted: {Reason}", path, e.Message);
            return false;
        }
    }

    public void Dispose()
    {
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
}

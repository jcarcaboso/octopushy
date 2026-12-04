using System.Data;
using System.Formats.Tar;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Octopushy.Server.Agents;
using Octopushy.Server.Data;
using Octopushy.Server.Notifications;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>A run that was not settled when the backup was taken: listed for people, never restored.</summary>
public sealed record UnsettledRun(Guid Id, long Number, string Status, string Operation, string? Resource);

/// <summary>What one section of a backup holds: its rows, how many files they were written in, and the SHA-256 of those files in order.</summary>
public sealed record BackupSectionManifest(string Name, int Rows, int Parts, string Sha256);

/// <summary>The last file of a backup's archive, <c>manifest.json</c>.</summary>
public sealed record BackupManifest(
    int FormatVersion,
    string AppVersion,
    string? Migration,
    DateTimeOffset CreatedAt,
    string CreatedBy,
    bool IncludesSecrets,
    IReadOnlyList<BackupSectionManifest> Sections,
    IReadOnlyList<string> OmittedKeys,
    IReadOnlyList<UnsettledRun> UnsettledRuns,
    long LastNotificationId);

/// <summary>
/// Writes a backup of the installation and restores one into a new installation. See docs/backups.md and
/// docs/adr/0011-system-backups.md. The rows are the entities <see cref="BackupRegistry.Included"/> names, one JSON object a
/// line, in a tar archive inside <see cref="BackupCipher"/>'s encryption.
/// </summary>
public sealed class SystemBackups(OctopushyDb db, Envelope envelope, TimeProvider clock, ILogger<SystemBackups> logger)
{
    public const string ManifestName = "manifest.json";

    /// <summary>The lock a restore and account setup take on <c>users</c>, so only one of them adds accounts to a new installation.</summary>
    internal const string UsersLock = "EXCLUSIVE";

    /// <summary>Rows are written in files of about this size, so neither side holds a whole section in memory.</summary>
    private const int PartBytes = 4 * 1024 * 1024;

    /// <summary>The largest file a restore reads: a part, which holds one row at least, and an OpenTofu state is at most 32 MiB.</summary>
    private const int MaxPartBytes = 128 * 1024 * 1024;

    private static readonly JsonSerializerOptions ManifestJson = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    /// <summary>Whatever the server holds that is not settled: queued, running, waiting or uncertain.</summary>
    public Task<List<UnsettledRun>> UnsettledRunsAsync(CancellationToken ct) =>
        db.Runs.AsNoTracking()
            .Where(r => r.Status != RunStatuses.Succeeded && r.Status != RunStatuses.Failed && r.Status != RunStatuses.Cancelled)
            .OrderBy(r => r.Number)
            .Select(r => new UnsettledRun(r.Id, r.Number, r.Status, r.Operation, db.Resources.Where(x => x.Id == r.ResourceId).Select(x => x.Address).FirstOrDefault()))
            .ToListAsync(ct);

    /// <summary>
    /// The keys a backup without secrets leaves out, each with its latest version: secret values and every <c>system/</c> key
    /// but the containers' host-key pins. See <see cref="BackupExportScope.KeptWithoutSecrets"/>.
    /// </summary>
    public async Task<Dictionary<string, int>> OmittedKeysAsync(CancellationToken ct)
    {
        var kept = db.StoreEntries.Where(BackupExportScope.KeptWithoutSecrets).Select(e => e.Key);
        return await db.StoreEntries.AsNoTracking().Where(e => !kept.Contains(e.Key)).ToDictionaryAsync(e => e.Key, e => e.LatestVersion, ct);
    }

    /// <summary>
    /// Records that a backup is taken and writes it, from one snapshot of the database, to <paramref name="output"/>. Nothing is
    /// locked: it is a read, in one REPEATABLE READ, READ ONLY transaction.
    /// </summary>
    /// <param name="notify">Whether it is told as <c>backup-created</c>; a backup the schedule takes is not, see docs/backups.md.</param>
    public async Task<BackupManifest> ExportAsync(Stream output, string passphrase, bool includeSecrets, string createdBy, CancellationToken ct,
        bool notify = true)
    {
        if (passphrase.Length < BackupCipher.MinimumPassphraseLength)
            throw new ArgumentException($"Use a passphrase of at least {BackupCipher.MinimumPassphraseLength} characters.", nameof(passphrase));

        var now = clock.GetUtcNow();
        if (notify)
        {
            NotificationHub.BackupCreated(db, createdBy, includeSecrets, now);
            await db.SaveChangesAsync(ct);
            db.ChangeTracker.Clear();
        }

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, ct);
        await db.Database.ExecuteSqlRawAsync("SET TRANSACTION READ ONLY", ct);
        var omitted = includeSecrets ? [] : await OmittedKeysAsync(ct);
        var scope = new BackupExportScope(includeSecrets);
        var unsettled = await UnsettledRunsAsync(ct);
        var lastNotification = await db.Notifications.MaxAsync(n => (long?)n.Id, ct) ?? 0;
        var migration = (await db.Database.GetAppliedMigrationsAsync(ct)).LastOrDefault();

        await using var encrypted = await BackupCipher.StartAsync(output, passphrase, ct);
        var sections = new List<BackupSectionManifest>();
        // Not disposed on an error: without its end and the last encrypted part, the file reads as cut short.
        var tar = new TarWriter(encrypted, TarEntryFormat.Pax, leaveOpen: true);
        foreach (var section in BackupRegistry.Included)
        {
            var writer = new SectionWriter(tar, section.Name, now);
            if (!section.SecretsOnly || includeSecrets)
                await WriteRowsAsync(section, scope, omitted, writer, ct);
            sections.Add(await writer.CompleteAsync(ct));
        }

        var manifest = new BackupManifest(BackupCipher.FormatVersion, AgentUpdates.TargetVersion, migration, now, createdBy, includeSecrets, sections,
            [.. omitted.Keys.Order(StringComparer.Ordinal)], unsettled, lastNotification);
        await WriteEntryAsync(tar, ManifestName, JsonSerializer.SerializeToUtf8Bytes(manifest, ManifestJson), now, ct);
        await tar.DisposeAsync();
        await encrypted.FinishAsync(ct);
        logger.LogWarning("{User} took a backup {Secrets} secrets.", createdBy, includeSecrets ? "with" : "without");
        return manifest;
    }

    private async Task WriteRowsAsync(BackupSection section, BackupExportScope scope, Dictionary<string, int> omitted, SectionWriter writer, CancellationToken ct)
    {
        // A key left out keeps its last version number, as a deleted key does, so one entered again never reuses a number
        // that a run, a guest's followed versions or a pinned reference recorded for the old value.
        var tombstones = section.EntityType == typeof(DeletedStoreKey) ? new Dictionary<string, int>(omitted) : null;
        await foreach (var row in section.ReadAsync(db, scope, ct))
        {
            if (tombstones is not null && row is DeletedStoreKey deleted && tombstones.Remove(deleted.Key, out var latest))
                deleted.LatestVersion = Math.Max(deleted.LatestVersion, latest);
            await writer.AddAsync(Write(section, row), ct);
        }

        foreach (var (key, latest) in tombstones ?? [])
        {
            await writer.AddAsync(Write(section, new DeletedStoreKey { Key = key, LatestVersion = latest, DeletedAt = clock.GetUtcNow(), DeletedBy = "backup without secrets" }), ct);
        }
    }

    private JsonObject Write(BackupSection section, object row)
    {
        try
        {
            return section.Write(row, db.Model, envelope);
        }
        catch (CryptographicException e)
        {
            throw new InvalidOperationException($"A value in {section.Name} cannot be decrypted with this server's key, so no backup was written.", e);
        }
    }

    private static async Task WriteEntryAsync(TarWriter tar, string name, byte[] content, DateTimeOffset at, CancellationToken ct)
    {
        using var data = new MemoryStream(content, writable: false);
        await tar.WriteEntryAsync(new PaxTarEntry(TarEntryType.RegularFile, name)
        {
            DataStream = data,
            ModificationTime = at,
            Mode = UnixFileMode.UserRead | UnixFileMode.UserWrite,
        }, ct);
    }

    /// <summary>Writes one section's rows in files of about <see cref="PartBytes"/>, hashing them in order.</summary>
    private sealed class SectionWriter(TarWriter tar, string name, DateTimeOffset at)
    {
        private readonly IncrementalHash _hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        private readonly MemoryStream _buffer = new();
        private int _rows;
        private int _parts;

        public async Task AddAsync(JsonObject row, CancellationToken ct)
        {
            var line = Encoding.UTF8.GetBytes(row.ToJsonString() + "\n");
            _buffer.Write(line);
            _rows++;
            if (_buffer.Length >= PartBytes)
                await FlushAsync(ct);
        }

        private async Task FlushAsync(CancellationToken ct)
        {
            if (_buffer.Length == 0)
                return;
            var content = _buffer.ToArray();
            _hash.AppendData(content);
            _parts++;
            await WriteEntryAsync(tar, PartName(name, _parts), content, at, ct);
            CryptographicOperations.ZeroMemory(content);
            CryptographicOperations.ZeroMemory(_buffer.GetBuffer());
            _buffer.SetLength(0);
        }

        public async Task<BackupSectionManifest> CompleteAsync(CancellationToken ct)
        {
            await FlushAsync(ct);
            var manifest = new BackupSectionManifest(name, _rows, _parts, Convert.ToHexStringLower(_hash.GetHashAndReset()));
            _hash.Dispose();
            return manifest;
        }
    }

    private static string PartName(string section, int part) => $"sections/{section}/{part:D5}.jsonl";

    /// <summary>
    /// Why this installation cannot take a restore, or null when it can: it has no account, and holds nothing but what a new
    /// server makes by itself, which is the agent CA and the repository settings. A restore replaces those.
    /// </summary>
    public async Task<string?> NotEmptyAsync(CancellationToken ct)
    {
        if (await db.Users.AnyAsync(ct))
            return "This installation already has an account. A backup restores only into a new installation.";
        var made = BackupRegistry.ServerMadeKeys.ToList();
        var holding = new List<string>();
        foreach (var entity in db.Model.GetEntityTypes().OrderBy(e => e.GetTableName(), StringComparer.Ordinal))
        {
            var table = entity.GetTableName()!;
            var has = entity.ClrType == typeof(RepositorySettings) ? false
                : entity.ClrType == typeof(StoreEntry) ? await db.StoreEntries.AnyAsync(e => !made.Contains(e.Key), ct)
                : entity.ClrType == typeof(StoreVersion) ? await db.StoreVersions.AnyAsync(v => !made.Contains(v.Key), ct)
                                : await (Task<bool>)AnyMethod.MakeGenericMethod(entity.ClrType).Invoke(null, [db, ct])!;
            if (has)
                holding.Add(table);
        }

        return holding.Count == 0 ? null
            : $"This installation is not empty: it has {string.Join(", ", holding)}. A backup restores only into a new installation.";
    }

    private static readonly System.Reflection.MethodInfo AnyMethod =
        typeof(SystemBackups).GetMethod(nameof(AnyAsync), System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!;

    private static Task<bool> AnyAsync<T>(OctopushyDb db, CancellationToken ct) where T : class => db.Set<T>().AnyAsync(ct);

    /// <summary>
    /// Restores a backup into this installation, in one SERIALIZABLE transaction: on any error nothing is changed. Called with
    /// the stream <see cref="BackupCipher.OpenAsync"/> returned, which already checked the passphrase.
    /// </summary>
    public async Task<BackupManifest> RestoreAsync(BackupCipher.DecryptingStream input, CancellationToken ct)
    {
        var tracking = db.ChangeTracker.AutoDetectChangesEnabled;
        db.ChangeTracker.AutoDetectChangesEnabled = false;
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        try
        {
            // Before the first query, so the transaction's snapshot is taken with it held: an account set up meanwhile either
            // committed first, and is seen below, or waits for this restore and is then refused by setup's own check.
            await db.Database.ExecuteSqlRawAsync($"LOCK TABLE users IN {UsersLock} MODE", ct);
            if (await NotEmptyAsync(ct) is { } refusal)
                throw new BackupException(BackupFailures.NotEmpty, refusal);
            var made = BackupRegistry.ServerMadeKeys.ToList();
            await db.StoreVersions.Where(v => made.Contains(v.Key)).ExecuteDeleteAsync(ct);
            await db.StoreEntries.Where(e => made.Contains(e.Key)).ExecuteDeleteAsync(ct);
            await db.RepositorySettings.ExecuteDeleteAsync(ct);

            var scope = new BackupRestoreScope(clock.GetUtcNow());
            var manifest = await ReadAsync(input, scope, ct);

            var restored = clock.GetUtcNow();
            await db.Database.ExecuteSqlRawAsync(
                "SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT max(id) FROM users), 0) + 1, false)", ct);
            if (manifest.LastNotificationId > 0)
            {
                // A webhook receiver drops an event whose id it has seen, so ids go on from the backup's, and the restored
                // webhook sends what is told from now on.
                await db.Database.ExecuteSqlRawAsync(
                    "SELECT setval(pg_get_serial_sequence('notifications', 'id'), {0} + 1, false)", [manifest.LastNotificationId], ct);
            }
            await db.Webhooks.ExecuteUpdateAsync(s => s
                .SetProperty(w => w.Position, manifest.LastNotificationId)
                .SetProperty(w => w.Attempts, 0)
                .SetProperty(w => w.Refusals, 0)
                .SetProperty(w => w.NextAttemptAt, (DateTimeOffset?)null)
                .SetProperty(w => w.Generation, w => w.Generation + 1), ct);
            NotificationHub.SystemRestored(db, manifest.CreatedAt, scope.ScheduleTurnedOff, restored);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            logger.LogWarning("Restored the backup {User} took at {CreatedAt} with release {Version}.", manifest.CreatedBy, manifest.CreatedAt, manifest.AppVersion);
            return manifest;
        }
        catch (DbUpdateException e)
        {
            throw new BackupException(BackupFailures.Corrupt, $"The backup's rows could not be written: {e.InnerException?.Message ?? e.Message}", e);
        }
        finally
        {
            db.ChangeTracker.Clear();
            db.ChangeTracker.AutoDetectChangesEnabled = tracking;
        }
    }

    private async Task<BackupManifest> ReadAsync(BackupCipher.DecryptingStream input, BackupRestoreScope scope, CancellationToken ct)
    {
        var order = BackupRegistry.Included.Select(s => s.Name).ToList();
        var read = new Dictionary<string, (int Rows, int Parts, IncrementalHash Hash)>();
        BackupManifest? manifest = null;
        var current = -1;
        try
        {
            using var tar = new TarReader(input, leaveOpen: true);
            while (await tar.GetNextEntryAsync(copyData: false, ct) is { } entry)
            {
                if (manifest is not null || entry.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile) || entry.DataStream is null)
                    throw Corrupt($"The archive inside the backup has an unexpected entry, {entry.Name}.");
                var content = await ReadEntryAsync(entry.DataStream, ct);
                if (entry.Name == ManifestName)
                {
                    manifest = JsonSerializer.Deserialize<BackupManifest>(content, ManifestJson) ?? throw Corrupt("The backup's manifest is empty.");
                    continue;
                }

                var parts = entry.Name.Split('/');
                var index = parts is ["sections", var name, _] ? order.IndexOf(name) : -1;
                if (index < current || index < 0)
                    throw Corrupt($"The archive inside the backup has an unexpected entry, {entry.Name}.");
                current = index;
                var section = BackupRegistry.Included[index];
                var (rows, count, hash) = read.TryGetValue(section.Name, out var seen) ? seen : (0, 0, IncrementalHash.CreateHash(HashAlgorithmName.SHA256));
                if (entry.Name != PartName(section.Name, count + 1))
                    throw Corrupt($"The archive inside the backup has an unexpected entry, {entry.Name}.");
                hash.AppendData(content);
                rows += await ImportAsync(section, content, input.FormatVersion, scope, ct);
                read[section.Name] = (rows, count + 1, hash);
            }

            await input.DrainAsync(ct);
        }
        catch (Exception e) when (e is InvalidDataException or FormatException or EndOfStreamException or JsonException or NotSupportedException or ArgumentException)
        {
            throw Corrupt($"The archive inside the backup cannot be read: {e.Message}", e);
        }

        if (manifest is null)
            throw Corrupt("The backup has no manifest.");
        manifest = Upgrade(input.FormatVersion, manifest);
        var listed = manifest.Sections.Select(s => s.Name).ToList();
        if (!listed.SequenceEqual(order))
            throw Corrupt("The backup's manifest does not list the sections this format has.");
        foreach (var expected in manifest.Sections)
        {
            var (rows, parts, hash) = read.TryGetValue(expected.Name, out var seen) ? seen : (0, 0, IncrementalHash.CreateHash(HashAlgorithmName.SHA256));
            var digest = Convert.ToHexStringLower(hash.GetHashAndReset());
            hash.Dispose();
            if (rows != expected.Rows || parts != expected.Parts || digest != expected.Sha256)
                throw Corrupt($"The backup's {expected.Name} do not match its manifest.");
        }

        return manifest;
    }

    /// <summary>Brings an older format's manifest to this one; see <see cref="BackupSection.Upgrade"/>.</summary>
    private static BackupManifest Upgrade(int formatVersion, BackupManifest manifest) =>
        manifest.FormatVersion == formatVersion && formatVersion == BackupCipher.FormatVersion ? manifest
            : throw Corrupt("The backup's manifest and header name different formats.");

    private async Task<int> ImportAsync(BackupSection section, byte[] content, int formatVersion, BackupRestoreScope scope, CancellationToken ct)
    {
        var rows = 0;
        var start = 0;
        while (start < content.Length)
        {
            var end = Array.IndexOf(content, (byte)'\n', start);
            if (end < 0)
                throw Corrupt($"A file of {section.Name} does not end with a whole row.");
            var line = JsonNode.Parse(content.AsSpan(start, end - start)) as JsonObject ?? throw Corrupt($"A row of {section.Name} is not an object.");
            start = end + 1;
            object entity;
            try
            {
                entity = section.Read(BackupSection.Upgrade(formatVersion, section.Name, line), db.Model, envelope);
            }
            catch (Exception e) when (e is JsonException or InvalidOperationException or ArgumentException)
            {
                throw Corrupt($"A row of {section.Name} cannot be read: {e.Message}", e);
            }

            section.Restore(entity, scope);
            section.Add(db, entity);
            rows++;
        }

        await db.SaveChangesAsync(ct);
        db.ChangeTracker.Clear();
        CryptographicOperations.ZeroMemory(content);
        return rows;
    }

    private static async Task<byte[]> ReadEntryAsync(Stream data, CancellationToken ct)
    {
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await data.ReadAsync(chunk, ct)) > 0)
        {
            if (buffer.Length + read > MaxPartBytes)
                throw Corrupt("A file inside the backup is larger than any this release writes.");
            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    private static BackupException Corrupt(string message, Exception? inner = null) => new(BackupFailures.Corrupt, message, inner);
}

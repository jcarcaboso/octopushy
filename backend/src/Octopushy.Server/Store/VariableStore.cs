using System.Text;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Octopushy.Definitions;
using Octopushy.Server.Data;

namespace Octopushy.Server.Store;

public class StoreException(string message) : Exception(message);

public sealed class StoreConflictException(string message) : StoreException(message);

/// <summary>
/// The built-in variable store: a key/value dictionary whose values are encrypted at rest.
/// Plain values are listed; secret values are concealed and read back only when an operator reveals them.
/// </summary>
public sealed partial class VariableStore(OctopushyDb db, Envelope envelope, TimeProvider clock)
{
    public const string SystemScope = LabRepositoryLoader.SystemScope;

    public Task<List<StoreEntry>> ListAsync(CancellationToken cancellationToken) =>
        db.StoreEntries.AsNoTracking().OrderBy(e => e.Key).ToListAsync(cancellationToken);

    /// <summary>
    /// Sets a value from the API, as the active version at once, a secret's too. Keys in the system scope are refused.
    /// </summary>
    /// <param name="generation">For a value a deploy generates, the <see cref="GeneratedValue"/> the new version belongs to.</param>
    /// <param name="actor">The person who saved it, recorded with the new version together with <paramref name="note"/>.</param>
    /// <param name="expectedCurrentVersion">When given, the active version the caller saw; 0 when it saw no entry.</param>
    public Task SetAsync(string key, string value, string visibility, string? description, CancellationToken cancellationToken, Guid? generation = null,
        string? actor = null, string? note = null, int? expectedCurrentVersion = null)
    {
        CheckUserKey(key);
        CheckOptionalNote(note);
        return SetValueAsync(key, value, visibility, description, false, cancellationToken, generation, actor, note, expectedCurrentVersion);
    }

    /// <summary>Sets a value in any scope, for the server's own credentials.</summary>
    public Task SetInternalAsync(string key, string value, string visibility, string? description, CancellationToken cancellationToken) =>
        SetValueAsync(key, value, visibility, description, true, cancellationToken);

    private async Task SetValueAsync(string key, string value, string visibility, string? description, bool internalWrite, CancellationToken cancellationToken,
        Guid? generation = null, string? actor = null, string? note = null, int? expectedCurrentVersion = null)
    {
        await PutValueAsync(key, value, visibility, description, internalWrite, cancellationToken, generation, actor, note, expectedCurrentVersion);
        await SaveAsync(cancellationToken);
    }

    /// <summary>
    /// Adds a version of a server-owned value and makes it current, without saving: the caller's own save commits it
    /// together with its other changes, or not at all. Returns the new version.
    /// </summary>
    public Task<int> AddInternalAsync(string key, string value, string visibility, string? description, CancellationToken cancellationToken) =>
        PutValueAsync(key, value, visibility, description, true, cancellationToken);

    private async Task<int> PutValueAsync(string key, string value, string visibility, string? description, bool internalWrite, CancellationToken cancellationToken,
        Guid? generation = null, string? actor = null, string? note = null, int? expectedCurrentVersion = null)
    {
        if (!KeyPattern().IsMatch(key))
        {
            throw new StoreException("A key is one or more segments of letters, digits, '.', '_', or '-', separated by '/'.");
        }

        if (visibility is not (Visibilities.Plain or Visibilities.Secret))
        {
            throw new StoreException("Visibility is plain or secret.");
        }

        var now = clock.GetUtcNow();
        // An entry added earlier in this unit of work and not saved yet is the same entry.
        var entry = db.StoreEntries.Local.FirstOrDefault(e => e.Key == key)
            ?? await db.StoreEntries.FirstOrDefaultAsync(e => e.Key == key, cancellationToken);
        // The concurrency token on CurrentVersion makes this hold until the save, not only at this read.
        if (expectedCurrentVersion is { } expected && expected != (entry?.CurrentVersion ?? 0))
        {
            throw new StoreConflictException(expected == 0 ? $"'{key}' already exists." : "The active version changed. Refresh and review before saving.");
        }

        if (entry is null)
        {
            // A key deleted before continues its numbering: an old version number never names a new value.
            entry = new StoreEntry { Key = key, Visibility = visibility, CreatedAt = now, LatestVersion = await DeletedLatestVersionAsync(key, cancellationToken) };
            db.StoreEntries.Add(entry);
        }
        else if (entry.Visibility == Visibilities.Secret && visibility == Visibilities.Plain)
        {
            throw new StoreException("A secret cannot be made plain.");
        }
        else if (entry.Visibility == Visibilities.Secret && !internalWrite && string.IsNullOrEmpty(value))
        {
            throw new StoreException("A new value of a secret must not be empty.");
        }

        entry.Visibility = visibility;
        entry.Description = description ?? entry.Description;
        entry.LatestVersion++;
        entry.CurrentVersion = entry.LatestVersion;
        entry.UpdatedAt = now;
        var (ciphertext, wrapped) = envelope.Seal(Encoding.UTF8.GetBytes(value), Context(key, entry.CurrentVersion));
        db.StoreVersions.Add(new StoreVersion
        {
            Key = key,
            Version = entry.CurrentVersion,
            Ciphertext = ciphertext,
            WrappedKey = wrapped,
            CreatedAt = now,
            ActivatedAt = now,
            ActivatedBy = actor ?? "initial-or-internal",
            ActivationNote = actor is null ? "Initial value or immediate plain/system value update; not an automated credential check." : Trimmed(note),
            GenerationId = generation,
        });
        return entry.CurrentVersion;
    }

    /// <summary>Stores a replacement without changing the active version.</summary>
    public async Task<int> StageAsync(string key, string value, string? description, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        return await StageValueAsync(key, value, description, cancellationToken);
    }

    /// <summary>A candidate version of a server-owned secret. The operator endpoints stay closed to system/.</summary>
    public Task<int> StageInternalAsync(string key, string value, CancellationToken cancellationToken) =>
        StageValueAsync(key, value, null, cancellationToken);

    private async Task<int> StageValueAsync(string key, string value, string? description, CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(value))
        {
            throw new StoreException("A candidate value must not be empty.");
        }

        var entry = await db.StoreEntries.FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException("Create the initial value before staging a replacement.");
        if (entry.Visibility != Visibilities.Secret)
        {
            throw new StoreException("Only secret entries have staged credential replacements.");
        }

        var now = clock.GetUtcNow();
        var version = ++entry.LatestVersion;
        entry.UpdatedAt = now;
        entry.Description = description ?? entry.Description;
        var (ciphertext, wrapped) = envelope.Seal(Encoding.UTF8.GetBytes(value), Context(key, version));
        db.StoreVersions.Add(new StoreVersion
        {
            Key = key,
            Version = version,
            Ciphertext = ciphertext,
            WrappedKey = wrapped,
            CreatedAt = now,
        });
        await SaveAsync(cancellationToken);
        return version;
    }

    /// <summary>Operator-attested promotion, not proof of upstream authentication.</summary>
    public async Task PromoteAsync(string key, int version, int expectedCurrentVersion, string? verificationNote, string actor, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        CheckOptionalNote(verificationNote);
        var entry = await db.StoreEntries.FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException($"There is no entry '{key}'.");
        if (entry.Visibility != Visibilities.Secret)
        {
            throw new StoreException("Only secret entries support credential promotion.");
        }

        if (entry.CurrentVersion != expectedCurrentVersion)
        {
            throw new StoreConflictException("The active version changed. Refresh and review before promoting.");
        }

        var candidate = await db.StoreVersions.FirstOrDefaultAsync(v => v.Key == key && v.Version == version, cancellationToken)
            ?? throw new StoreException("The selected version does not exist.");
        if (candidate.RevokedAt is not null)
        {
            throw new StoreException("A revoked version cannot be promoted.");
        }

        if (entry.CurrentVersion == version)
        {
            throw new StoreConflictException("The selected version is already active.");
        }

        Activate(entry, candidate, clock.GetUtcNow(), actor, verificationNote);
        await SaveAsync(cancellationToken);
    }

    /// <summary>The one way a version becomes the active one, whoever asks.</summary>
    internal static void Activate(StoreEntry entry, StoreVersion version, DateTimeOffset now, string actor, string? note)
    {
        entry.CurrentVersion = version.Version;
        entry.UpdatedAt = now;
        version.ActivatedAt = now;
        version.ActivatedBy = actor;
        version.ActivationNote = Trimmed(note);
    }

    /// <summary>The one way a version stops being released, whoever asks.</summary>
    internal static void Revoke(StoreEntry entry, StoreVersion version, DateTimeOffset now, string actor, string reason)
    {
        version.RevokedAt = now;
        version.RevokedBy = actor;
        version.RevocationNote = reason.Trim();
        entry.UpdatedAt = now;
    }

    /// <summary>Blocks subsequent release; does not retract assignments or revoke a provider token.</summary>
    public async Task RevokeAsync(string key, int version, string reason, string actor, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        CheckNote(reason, "A revocation reason is required.");
        var entry = await db.StoreEntries.FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException($"There is no entry '{key}'.");
        if (entry.Visibility != Visibilities.Secret)
        {
            throw new StoreException("Only secret entries support credential revocation.");
        }

        var value = await db.StoreVersions.FirstOrDefaultAsync(v => v.Key == key && v.Version == version, cancellationToken)
            ?? throw new StoreException("The selected version does not exist.");
        if (value.RevokedAt is not null)
        {
            throw new StoreConflictException("The selected version is already revoked.");
        }

        Revoke(entry, value, clock.GetUtcNow(), actor, reason);
        await SaveAsync(cancellationToken);
    }

    /// <summary>Changes only the description of an entry.</summary>
    /// <param name="expectedCurrentVersion">When given, the active version the caller saw, as for <see cref="SetAsync"/>.</param>
    public async Task DescribeAsync(string key, string? description, CancellationToken cancellationToken, int? expectedCurrentVersion = null)
    {
        CheckUserKey(key);
        var entry = await db.StoreEntries.FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException($"There is no entry '{key}'.");
        if (expectedCurrentVersion is { } expected && expected != entry.CurrentVersion)
        {
            throw new StoreConflictException(expected == 0 ? $"'{key}' already exists." : "The active version changed. Refresh and review before saving.");
        }
        entry.Description = description;
        entry.UpdatedAt = clock.GetUtcNow();
        await SaveAsync(cancellationToken);
    }

    /// <summary>Keeps the key out of every purge, or lets a purge delete it again. Its value and versions are untouched.</summary>
    public async Task ExcludeFromPurgeAsync(string key, bool excluded, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        var entry = await db.StoreEntries.FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException($"There is no entry '{key}'.");
        entry.PurgeExcluded = excluded;
        await SaveAsync(cancellationToken);
    }

    /// <summary>The current value and version, for the server's own use.</summary>
    public async Task<(string Value, int Version)?> GetAsync(string key, CancellationToken cancellationToken)
    {
        var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, cancellationToken);
        if (entry is null)
        {
            return null;
        }

        var version = await db.StoreVersions.AsNoTracking()
            .FirstAsync(v => v.Key == key && v.Version == entry.CurrentVersion, cancellationToken);
        if (version.RevokedAt is not null || version.ActivatedAt is null)
        {
            return null;
        }
        var plaintext = envelope.Open(version.Ciphertext, version.WrappedKey, Context(key, version.Version));
        return (Encoding.UTF8.GetString(plaintext), version.Version);
    }

    /// <summary>
    /// One exact version of a server-owned credential, for the single caller that releases it. A
    /// revoked version is refused, and an unpromoted one unless a rotation is testing it.
    /// </summary>
    public async Task<string?> GetVersionInternalAsync(string key, int number, CancellationToken cancellationToken, bool candidate = false)
    {
        var version = await db.StoreVersions.AsNoTracking()
            .FirstOrDefaultAsync(v => v.Key == key && v.Version == number && v.RevokedAt == null && (candidate || v.ActivatedAt != null), cancellationToken);
        return version is null ? null : Encoding.UTF8.GetString(envelope.Open(version.Ciphertext, version.WrappedKey, Context(key, number)));
    }

    /// <summary>
    /// A version's value for masking only, whatever its state: one revoked since it was released still has to be masked
    /// in what the attempt it went to reports. Null when the version is gone.
    /// </summary>
    public async Task<string?> OpenForMaskingAsync(string key, int number, CancellationToken cancellationToken)
    {
        var version = await db.StoreVersions.AsNoTracking().FirstOrDefaultAsync(v => v.Key == key && v.Version == number, cancellationToken);
        return version is null ? null : Encoding.UTF8.GetString(envelope.Open(version.Ciphertext, version.WrappedKey, Context(key, number)));
    }

    /// <summary>
    /// One version's value, whatever its state, for an operator who asked to see it to compare versions. Revealing it releases it
    /// to nothing. Null when the version does not exist.
    /// </summary>
    public Task<string?> RevealVersionAsync(string key, int number, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        return OpenForMaskingAsync(key, number, cancellationToken);
    }

    /// <summary>The value of a plain entry; secrets are never returned.</summary>
    public Task<string?> GetPlainAsync(string key, CancellationToken cancellationToken) =>
        key.StartsWith(SystemScope, StringComparison.Ordinal) ? Task.FromResult<string?>(null) : ActiveValueAsync(key, plainOnly: true, cancellationToken);

    /// <summary>
    /// The active value of a key outside the system scope, plain or secret, for an operator who asked to see it. Null when the
    /// key is missing or its active version is revoked or was never promoted.
    /// </summary>
    public Task<string?> RevealAsync(string key, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        return ActiveValueAsync(key, plainOnly: false, cancellationToken);
    }

    /// <summary>
    /// The number of lines in the active value of a key outside the system scope, so a list can tell a file from a one-line value
    /// without showing either. Null when <see cref="RevealAsync"/> would return null.
    /// </summary>
    public async Task<int?> ActiveLinesAsync(string key, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        return Lines(await ActiveValueAsync(key, plainOnly: false, cancellationToken));
    }

    /// <summary>Lines split on a newline; one trailing newline ends the last line and does not start another.</summary>
    public static int? Lines(string? value) =>
        value is null ? null : value.AsSpan().Count('\n') + (value.EndsWith('\n') ? 0 : 1);

    private async Task<string?> ActiveValueAsync(string key, bool plainOnly, CancellationToken cancellationToken)
    {
        // Visibility and the immutable version come from one database snapshot. A
        // concurrent plain -> secret update must never return the new secret value.
        var value = await (from entry in db.StoreEntries.AsNoTracking()
                           join version in db.StoreVersions.AsNoTracking()
                               on new { entry.Key, Version = entry.CurrentVersion } equals new { version.Key, version.Version }
                           where entry.Key == key && (!plainOnly || entry.Visibility == Visibilities.Plain) &&
                                 version.RevokedAt == null && version.ActivatedAt != null
                           select version).FirstOrDefaultAsync(cancellationToken);
        return value is null ? null : Encoding.UTF8.GetString(envelope.Open(value.Ciphertext, value.WrappedKey, Context(key, value.Version)));
    }

    /// <summary>
    /// The version the next write of <paramref name="key"/> creates: one after its latest, or, for a key not in the store, one
    /// after the last it had before it was deleted.
    /// </summary>
    public async Task<int> NextVersionAsync(string key, CancellationToken cancellationToken)
    {
        var latest = await db.StoreEntries.AsNoTracking().Where(e => e.Key == key).Select(e => (int?)e.LatestVersion).FirstOrDefaultAsync(cancellationToken);
        return (latest ?? await DeletedLatestVersionAsync(key, cancellationToken)) + 1;
    }

    private Task<int> DeletedLatestVersionAsync(string key, CancellationToken cancellationToken) =>
        db.DeletedStoreKeys.AsNoTracking().Where(d => d.Key == key).Select(d => d.LatestVersion).FirstOrDefaultAsync(cancellationToken);

    /// <summary>
    /// Deletes an entry once nothing needs it: every version's encrypted value goes, and the key leaves the list. Who received
    /// which version stays on record in <see cref="SecretResolution"/>, and the key's last version number is kept, so a key
    /// written again continues after it. Refused while a definition, an open change, a run that has not finished, or an attempt
    /// that may still receive it or report uses it.
    /// </summary>
    /// <param name="referencedBy">What else holds the key, as the caller knows it: see <see cref="Api.VariableUses.HoldingAsync"/>.</param>
    public async Task DeleteAsync(string key, IReadOnlyCollection<string> referencedBy, string actor, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        var users = referencedBy.Concat(await UnfinishedUsesAsync(key, cancellationToken)).Distinct(StringComparer.Ordinal).ToList();
        if (users.Count > 0)
        {
            throw new StoreException($"'{key}' is still used by {string.Join(", ", users)}. Delete it once nothing uses it.");
        }

        var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, cancellationToken);
        if (entry is null)
        {
            return;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // Only the entry as it was checked: a version staged or written since makes this a conflict, and nothing is deleted.
        var deleted = await db.StoreEntries.Where(e => e.Key == key && e.LatestVersion == entry.LatestVersion).ExecuteDeleteAsync(cancellationToken);
        if (deleted == 0)
        {
            throw new StoreConflictException("The entry changed concurrently. Refresh and try again.");
        }

        await db.StoreVersions.Where(v => v.Key == key).ExecuteDeleteAsync(cancellationToken);
        await RecordDeletionAsync(db, key, entry.LatestVersion, actor, clock.GetUtcNow(), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        // What this unit of work tracked of the key is gone too: a write after this one starts a new entry.
        DetachKey(key);
    }

    /// <summary>
    /// Copies the active value of <paramref name="sourceKey"/> to a new key <paramref name="targetKey"/>, keeping its visibility
    /// and description. With <paramref name="move"/>, deletes <paramref name="sourceKey"/> in the same transaction once nothing
    /// holds it, keeping its resolution audit and version watermark as <see cref="DeleteAsync"/> does. Values stay on the server
    /// and are re-sealed under the new key and version.
    /// </summary>
    /// <param name="sourceHolders">What holds <paramref name="sourceKey"/> when moving: see <see cref="Api.VariableUses.HoldingAsync"/>.</param>
    public async Task CopyAsync(string sourceKey, string targetKey, bool move, IReadOnlyCollection<string> sourceHolders,
        string actor, int? expectedCurrentVersion, CancellationToken cancellationToken)
    {
        CheckUserKey(sourceKey);
        CheckUserKey(targetKey);
        if (sourceKey == targetKey)
        {
            throw new StoreException("Choose a different key.");
        }

        var source = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == sourceKey, cancellationToken)
            ?? throw new StoreException($"There is no entry '{sourceKey}'.");
        if (expectedCurrentVersion is { } expected && expected != source.CurrentVersion)
        {
            throw new StoreConflictException("The active version changed. Refresh and review before continuing.");
        }

        var active = await db.StoreVersions.AsNoTracking()
            .FirstOrDefaultAsync(v => v.Key == sourceKey && v.Version == source.CurrentVersion, cancellationToken);
        if (active is null || active.RevokedAt is not null || active.ActivatedAt is null)
        {
            throw new StoreException($"'{sourceKey}' has no active version to {(move ? "move" : "duplicate")}.");
        }

        if (await db.StoreEntries.AsNoTracking().AnyAsync(e => e.Key == targetKey, cancellationToken))
        {
            throw new StoreConflictException($"'{targetKey}' already exists.");
        }

        if (move)
        {
            var users = sourceHolders.Concat(await UnfinishedUsesAsync(sourceKey, cancellationToken)).Distinct(StringComparer.Ordinal).ToList();
            if (users.Count > 0)
            {
                throw new StoreException($"'{sourceKey}' is still used by {string.Join(", ", users)}. Move it once nothing uses it, or duplicate it instead.");
            }
        }

        var plaintext = envelope.Open(active.Ciphertext, active.WrappedKey, Context(sourceKey, active.Version));
        var now = clock.GetUtcNow();
        var targetVersion = await DeletedLatestVersionAsync(targetKey, cancellationToken) + 1;
        var (ciphertext, wrapped) = envelope.Seal(plaintext, Context(targetKey, targetVersion));

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        if (move)
        {
            var deleted = await db.StoreEntries
                .Where(e => e.Key == sourceKey && e.CurrentVersion == source.CurrentVersion && e.LatestVersion == source.LatestVersion)
                .ExecuteDeleteAsync(cancellationToken);
            if (deleted == 0)
            {
                throw new StoreConflictException("The entry changed concurrently. Refresh and try again.");
            }

            await db.StoreVersions.Where(v => v.Key == sourceKey).ExecuteDeleteAsync(cancellationToken);
            await RecordDeletionAsync(db, sourceKey, source.LatestVersion, actor, now, cancellationToken);
        }

        db.StoreEntries.Add(new StoreEntry
        {
            Key = targetKey,
            Visibility = source.Visibility,
            Description = source.Description,
            PurgeExcluded = move && source.PurgeExcluded,
            CurrentVersion = targetVersion,
            LatestVersion = targetVersion,
            CreatedAt = now,
            UpdatedAt = now,
        });
        db.StoreVersions.Add(new StoreVersion
        {
            Key = targetKey,
            Version = targetVersion,
            Ciphertext = ciphertext,
            WrappedKey = wrapped,
            CreatedAt = now,
            ActivatedAt = now,
            ActivatedBy = actor,
            ActivationNote = $"{(move ? "Moved" : "Duplicated")} from {sourceKey} v{source.CurrentVersion}.",
        });
        await SaveAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        if (move)
        {
            DetachKey(sourceKey);
        }
    }

    private void DetachKey(string key)
    {
        var stale = db.ChangeTracker.Entries<StoreEntry>().Where(e => e.Entity.Key == key).Cast<Microsoft.EntityFrameworkCore.ChangeTracking.EntityEntry>()
            .Concat(db.ChangeTracker.Entries<StoreVersion>().Where(e => e.Entity.Key == key)).ToList();
        foreach (var tracked in stale)
        {
            tracked.State = EntityState.Detached;
        }
    }

    /// <summary>
    /// Replaces a secret with a plain value, for one that should have been public, such as a host key. A secret is never made
    /// plain in place, since a run that pinned one of its versions would be given it as a public value: every version's encrypted
    /// value goes, as <see cref="DeleteVersionAsync"/> deletes one, and <paramref name="value"/> becomes the next version, plain and
    /// active. The key stays, and so does who received which version. Refused while a definition pins one of its versions, or a
    /// run or an attempt that has not finished pinned one, asked for one or was given one. A run that binds the key without
    /// pinning a version takes the new value.
    /// </summary>
    /// <param name="referencedBy">The definitions that pin a version of the key: see <see cref="Api.VariableUses.PinningAsync"/>.</param>
    public async Task MakePlainAsync(string key, string value, IReadOnlyCollection<string> referencedBy, string actor, string? note,
        int expectedCurrentVersion, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        CheckOptionalNote(note);
        if (string.IsNullOrEmpty(value))
        {
            throw new StoreException("The plain value must not be empty.");
        }

        var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException($"There is no entry '{key}'.");
        if (entry.Visibility != Visibilities.Secret)
        {
            throw new StoreException($"'{key}' is plain already.");
        }

        if (entry.CurrentVersion != expectedCurrentVersion)
        {
            throw new StoreConflictException("The active version changed. Refresh and review before saving.");
        }

        var users = new List<string>(referencedBy);
        foreach (var number in await db.StoreVersions.AsNoTracking().Where(v => v.Key == key).Select(v => v.Version).ToListAsync(cancellationToken))
        {
            users.AddRange(await UnfinishedUsesAsync(key, cancellationToken, number));
        }

        users = users.Distinct(StringComparer.Ordinal).ToList();
        if (users.Count > 0)
        {
            throw new StoreException($"The secret versions of '{key}' are still used by {string.Join(", ", users)}. Make it plain once nothing uses them.");
        }

        var now = clock.GetUtcNow();
        var version = entry.LatestVersion + 1;
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // Only the entry as it was checked: a version staged or made active since makes this a conflict, and nothing changes.
        var updated = await db.StoreEntries
            .Where(e => e.Key == key && e.Visibility == Visibilities.Secret && e.CurrentVersion == entry.CurrentVersion && e.LatestVersion == entry.LatestVersion)
            .ExecuteUpdateAsync(e => e
                .SetProperty(x => x.Visibility, Visibilities.Plain)
                .SetProperty(x => x.LatestVersion, version)
                .SetProperty(x => x.CurrentVersion, version)
                .SetProperty(x => x.UpdatedAt, now), cancellationToken);
        if (updated == 0)
        {
            throw new StoreConflictException("The entry changed concurrently. Refresh and try again.");
        }

        await db.StoreVersions.Where(v => v.Key == key).ExecuteDeleteAsync(cancellationToken);
        foreach (var tracked in db.ChangeTracker.Entries<StoreEntry>().Where(e => e.Entity.Key == key).Cast<Microsoft.EntityFrameworkCore.ChangeTracking.EntityEntry>()
            .Concat(db.ChangeTracker.Entries<StoreVersion>().Where(e => e.Entity.Key == key)).ToList())
        {
            tracked.State = EntityState.Detached;
        }

        var (ciphertext, wrapped) = envelope.Seal(Encoding.UTF8.GetBytes(value), Context(key, version));
        db.StoreVersions.Add(new StoreVersion
        {
            Key = key,
            Version = version,
            Ciphertext = ciphertext,
            WrappedKey = wrapped,
            CreatedAt = now,
            ActivatedAt = now,
            ActivatedBy = actor,
            ActivationNote = Trimmed(note),
        });
        await SaveAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>Deletes a server-owned key and its versions, which nothing else refers to, keeping its last version number.</summary>
    public async Task DeleteInternalAsync(string key, string actor, CancellationToken cancellationToken)
    {
        var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, cancellationToken);
        if (entry is null)
        {
            return;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.StoreEntries.Where(e => e.Key == key).ExecuteDeleteAsync(cancellationToken);
        await db.StoreVersions.Where(v => v.Key == key).ExecuteDeleteAsync(cancellationToken);
        await RecordDeletionAsync(db, key, entry.LatestVersion, actor, clock.GetUtcNow(), cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>
    /// Deletes one version that is not the active one: its encrypted value goes, and its number is never given to another value.
    /// Who received it stays on record in <see cref="SecretResolution"/>. Refused while a definition pins it, or a run or an attempt
    /// that has not finished pinned it or was given it, as <see cref="DeleteAsync"/> is for the whole key.
    /// </summary>
    /// <param name="referencedBy">The definitions that pin this version, as the caller knows them: see <see cref="Api.VariableUses.PinningAsync"/>.</param>
    public async Task DeleteVersionAsync(string key, int number, IReadOnlyCollection<string> referencedBy, CancellationToken cancellationToken)
    {
        CheckUserKey(key);
        var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, cancellationToken)
            ?? throw new StoreException($"There is no entry '{key}'.");
        if (!await db.StoreVersions.AnyAsync(v => v.Key == key && v.Version == number, cancellationToken))
        {
            throw new StoreException("The selected version does not exist.");
        }

        if (entry.CurrentVersion == number)
        {
            throw new StoreException("The active version cannot be deleted. Make another version active first, or delete the key.");
        }

        var users = referencedBy.Concat(await UnfinishedUsesAsync(key, cancellationToken, number)).Distinct(StringComparer.Ordinal).ToList();
        if (users.Count > 0)
        {
            throw new StoreException($"v{number} of '{key}' is still used by {string.Join(", ", users)}. Delete it once nothing uses it.");
        }

        // Only while it is still not the active one: a version made active since is a conflict, and nothing is deleted.
        var deleted = await db.StoreVersions
            .Where(v => v.Key == key && v.Version == number && !db.StoreEntries.Any(e => e.Key == key && e.CurrentVersion == number))
            .ExecuteDeleteAsync(cancellationToken);
        if (deleted == 0)
        {
            throw new StoreConflictException("The entry changed concurrently. Refresh and try again.");
        }

        foreach (var tracked in db.ChangeTracker.Entries<StoreVersion>().Where(e => e.Entity.Key == key && e.Entity.Version == number).ToList())
        {
            tracked.State = EntityState.Detached;
        }
    }

    /// <summary>
    /// Records the last version of a key whose entry is being deleted, in the caller's transaction, so that a key written again
    /// continues after it. Never lowers what an earlier deletion recorded.
    /// </summary>
    internal static Task RecordDeletionAsync(OctopushyDb db, string key, int latestVersion, string actor, DateTimeOffset now, CancellationToken cancellationToken) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO deleted_store_keys (key, latest_version, deleted_at, deleted_by) VALUES ({key}, {latestVersion}, {now}, {actor})
            ON CONFLICT (key) DO UPDATE SET latest_version = GREATEST(deleted_store_keys.latest_version, EXCLUDED.latest_version),
                deleted_at = EXCLUDED.deleted_at, deleted_by = EXCLUDED.deleted_by
            """, cancellationToken);

    /// <summary>
    /// What may still need the key's value: a run that has not finished and binds it, pinned or not, since one waiting for
    /// approval or not yet dispatched takes it later; and an attempt that has not finished, which may still be given it, or
    /// was given it and still reports, so its logs and outputs are masked with it. A finished attempt needs nothing: what it
    /// reported was masked when it was kept, and a late result is withheld when its values cannot be read back.
    /// </summary>
    /// <param name="version">When given, only what holds that version: a run or attempt that pinned or asked for it, or was given it.</param>
    private async Task<List<string>> UnfinishedUsesAsync(string key, CancellationToken cancellationToken, int? version = null)
    {
        var uses = new List<string>();
        var runs = await db.Runs.AsNoTracking()
            .Where(r => r.Status != RunStatuses.Succeeded && r.Status != RunStatuses.Failed && r.Status != RunStatuses.Cancelled)
            .Select(r => new { r.Number, r.Context })
            .ToListAsync(cancellationToken);
        uses.AddRange(runs.Where(r => Binds(Orchestration.RunContext.Parse(r.Context), key, version)).OrderBy(r => r.Number).Select(r => $"run #{r.Number}"));

        var attempts = await db.Attempts.AsNoTracking()
            .Where(a => a.Status == AttemptStatuses.Queued || a.Status == AttemptStatuses.Assigned || a.Status == AttemptStatuses.Running)
            .Select(a => new
            {
                a.Context,
                Released = db.SecretResolutions.Any(r => r.AttemptId == a.Id && r.Key == key && (version == null || r.Version == version)),
                Run = db.Runs.Where(r => r.Id == a.RunId).Select(r => (long?)r.Number).FirstOrDefault(),
                Installation = db.Resources.Where(r => r.Id == a.ResourceId).Select(r => r.Address).FirstOrDefault(),
            })
            .ToListAsync(cancellationToken);
        foreach (var attempt in attempts.Where(a => a.Released || (a.Context is { } context && Binds(Orchestration.RunContext.Parse(context), key, version))))
        {
            uses.Add(attempt.Run is { } number ? $"run #{number}"
                : $"an observation of {attempt.Installation ?? "a removed installation"}");
        }

        return uses;
    }

    /// <summary>
    /// Whether a run or attempt binds <paramref name="key"/>, and with <paramref name="version"/>, that version: one it pinned or
    /// asked for. One that pinned nothing yet takes the active version, which is never deleted on its own.
    /// </summary>
    private static bool Binds(Orchestration.RunContext context, string key, int? version) =>
        context.Secrets.Any(s => s.Value == key && (version is null
            || (context.SecretVersions.TryGetValue(s.Key, out var pinned) ? pinned == version
                : context.RequestedSecretVersions.TryGetValue(s.Key, out var requested) && requested == version)));

    /// <summary>Resolves the keys an attempt needs and records each release; null names a missing key.</summary>
    public async Task<(Dictionary<string, string> Values, List<string> Missing)> ResolveForAttemptAsync(
        IReadOnlyDictionary<string, StoreReference> secretNamesToKeys,
        IReadOnlySet<string> requireSecret,
        Guid attemptId,
        Guid agentId,
        CancellationToken cancellationToken)
    {
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        var missing = new List<string>();
        foreach (var (name, reference) in secretNamesToKeys)
        {
            var key = reference.Key;
            var entry = await db.StoreEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Key == key, cancellationToken);
            var version = await db.StoreVersions.AsNoTracking()
                .FirstOrDefaultAsync(v => v.Key == key && v.Version == reference.Version, cancellationToken);
            if (key.StartsWith(SystemScope, StringComparison.Ordinal) || reference.Version is null ||
                entry is null || version is null || version.RevokedAt is not null || version.ActivatedAt is null ||
                (requireSecret.Contains(name) && entry.Visibility != Visibilities.Secret))
            {
                missing.Add($"{key} v{reference.Version}: unavailable, revoked, unpromoted, or not a secret");
                continue;
            }

            values[name] = Encoding.UTF8.GetString(envelope.Open(version.Ciphertext, version.WrappedKey, Context(key, version.Version)));
            db.SecretResolutions.Add(new SecretResolution
            {
                Key = key,
                Version = version.Version,
                AttemptId = attemptId,
                AgentId = agentId,
                ResolvedAt = clock.GetUtcNow(),
            });
        }

        if (missing.Count > 0)
        {
            // No partial release: neither audit rows nor plaintext leave this call.
            foreach (var audit in db.ChangeTracker.Entries<SecretResolution>().Where(e => e.State == EntityState.Added).ToList())
            {
                audit.State = EntityState.Detached;
            }

            values.Clear();
        }

        // The audit rows are saved by the caller with the hand-off that sends the values, never before it.
        return (values, missing);
    }

    private async Task SaveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            throw new StoreConflictException("The entry changed concurrently. Refresh and try again.");
        }
        catch (DbUpdateException e) when (e.InnerException is Npgsql.PostgresException { SqlState: "23505" })
        {
            throw new StoreConflictException("The entry changed concurrently. Refresh and try again.");
        }
    }

    internal static void CheckUserKey(string key)
    {
        if (string.IsNullOrEmpty(key) || !KeyPattern().IsMatch(key) || key.StartsWith(SystemScope, StringComparison.Ordinal))
        {
            throw new StoreException("Use a valid store key outside the reserved system/ scope.");
        }
    }

    private static void CheckNote(string? note, string message)
    {
        if (string.IsNullOrWhiteSpace(note) || note.Length > 2000)
        {
            throw new StoreException(message + " Maximum length: 2000 characters. Do not include credential values.");
        }
    }

    /// <summary>A note that may be left out: blank is none. Credential values do not belong in it.</summary>
    private static void CheckOptionalNote(string? note)
    {
        if (note is { Length: > 2000 })
        {
            throw new StoreException("A note has at most 2000 characters. Do not include credential values.");
        }
    }

    private static string? Trimmed(string? note) => string.IsNullOrWhiteSpace(note) ? null : note.Trim();

    /// <summary>What a version's value is sealed to; a backup seals a restored value to the same.</summary>
    internal static string Context(string key, int version) => $"store\0{key}\0{version}";

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9._-]*(?:/[A-Za-z0-9][A-Za-z0-9._-]*)*$")]
    private static partial Regex KeyPattern();
}

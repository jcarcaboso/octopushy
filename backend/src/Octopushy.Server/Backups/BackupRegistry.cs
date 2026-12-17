using System.Linq.Expressions;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Octopushy.Server.Data;
using Octopushy.Server.Store;

namespace Octopushy.Server.Backups;

/// <summary>
/// Every entity of <see cref="OctopushyDb"/>, and whether a backup holds it. A backup holds the state that cannot be rebuilt
/// from Git or the infrastructure, and leaves out history and what is rebuilt. <c>BackupTests</c> fails when an entity is in
/// neither list, and when an included entity's properties change without the format following. See docs/backups.md.
/// </summary>
public static class BackupRegistry
{
    /// <summary>
    /// What a backup holds, in the order it is written and restored: a row comes after every row it has a foreign key to.
    /// What a restore clears on a row is cleared there, with why; everything else comes back as it was.
    /// </summary>
    public static readonly IReadOnlyList<BackupSection> Included =
    [
        // Password hashes; sessions are not kept, so everyone signs in again.
        new BackupSection<User>("users", "The operator accounts.")
        {
            OnRestore = (u, _) => u.SessionStamp = Guid.NewGuid(),
        },
        new BackupSection<OperatorToken>("operator-tokens", "Operator CLI grants: only their hashes, as stored."),
        new BackupSection<RepositorySettings>("repository-settings", "Where the lab repository is, and which workflows source was confirmed.")
        {
            // Revisions are not restored, so the first sync reads the head again and records what it discovers again.
            OnRestore = (s, _) =>
            {
                (s.HeadCommit, s.HeadRevisionId, s.LastFetchAt, s.LastFetchError) = (null, null, null, null);
                (s.WorkflowsLastFetchAt, s.WorkflowsLastFetchError) = (null, null);
                (s.PendingWorkflowsRepository, s.PendingWorkflowsCredentialKey, s.PendingWorkflowsCredentialVersion, s.PendingWorkflowsCommit) =
                    (null, null, null, null);
            },
        },
        new BackupSection<InstallationTrust>("installation-trusts", "An operator's trust in an installation's endpoints."),
        // The commit a release tag first named is kept, and a tag moved since is not followed: a restore must not learn it again.
        new BackupSection<WorkflowReleaseRecord>("workflow-releases", "The commit each workflow release tag named when first seen."),
        new BackupSection<Resource>("resources", "Labs, installations, guests and services: which machine each guest is bound to, attachments and detachments.")
        {
            OnRestore = (r, _) =>
            {
                // Revisions are not restored; the first sync sets the latest and desired one again.
                (r.LastRevisionId, r.DesiredRevisionId, r.CheckedRevisionId, r.AppliedRevisionId) = (null, null, null, null);
                // A reservation is recoverable only while no observation from before it showed a machine at its VMID.
                // Observations are not restored, so a kept reservation could adopt a machine that was someone else's. Without
                // it, a machine at that VMID is refused as foreign and a person attaches it.
                (r.ReservedInstallation, r.ReservedNode, r.ReservedVmid, r.ReservedAt, r.ReservationAppliedAt) = (null, null, null, null, null);
            },
        },
        new BackupSection<GuestConfiguration>("guest-configurations", "Where each guest's setup stands, and the secret versions and reports it was last run with.")
        {
            // Revisions and runs are not restored; a disk report points at a run and is gathered again on the next scan.
            OnRestore = (c, _) => (c.DesiredRevisionId, c.AppliedRevisionId, c.DiskReport) = (null, null, null),
        },
        // The run each schedule last started is kept as an id; runs are not restored, so it leads nowhere.
        new BackupSection<GuestScheduleState>("guest-schedules", "The last slot each guest schedule dealt with, so none fires twice."),
        // Run ids on keys are evidence of which apply carried a key, and stay: a key spent by a run not restored is still spent.
        new BackupSection<GuestAccessKey>("guest-access-keys", "The public half and state of Octopushy's key on each guest.") { SecretsOnly = true },
        new BackupSection<GuestHostKey>("guest-host-keys", "The public half and state of each guest's SSH host key.") { SecretsOnly = true },
        new BackupSection<InstallationSnippetKey>("installation-snippet-keys", "The public half of each installation's snippet upload key.") { SecretsOnly = true },
        new BackupSection<StoreEntry>("store-entries", "The variable store's keys."),
        new BackupSection<StoreVersion>("store-versions", "Every version of every value, decrypted here and sealed again under the restoring server's key.")
        {
            Seal = new BackupSeal<StoreVersion>(v => VariableStore.Context(v.Key, v.Version), v => (v.Ciphertext, v.WrappedKey),
                (v, sealedValue) => (v.Ciphertext, v.WrappedKey) = sealedValue),
            // Deploys are not restored, so no restored version belongs to one: a deploy's cleanup never removes it.
            OnRestore = (v, _) => v.GenerationId = null,
        },
        new BackupSection<DeletedStoreKey>("deleted-store-keys", "The last version of each deleted key, so a key written again never reuses a version number."),
        new BackupSection<TofuState>("tofu-states", "Each guest's and stage's OpenTofu state head.")
        {
            // No attempt is restored, so none holds the lock.
            OnRestore = (s, _) => (s.LockAttemptId, s.LockedAt) = (null, null),
        },
        new BackupSection<TofuStateVersion>("tofu-state-versions", "Every kept OpenTofu state, decrypted here and sealed again under the restoring server's key.")
        {
            Seal = new BackupSeal<TofuStateVersion>(TofuStateStore.Context, v => (v.Ciphertext, v.WrappedKey),
                (v, sealedValue) => (v.Ciphertext, v.WrappedKey) = sealedValue),
        },
        new BackupSection<AgentRecord>("agents", "Enrolled agents and the certificate serials the CA issued them.")
        {
            SecretsOnly = true,
            OnRestore = (a, _) =>
            {
                // Paused by a person, so nothing runs before one has looked: OpenTofu state may be older than the machines.
                a.Draining = true;
                a.ConnectedAt = null;
                // An update in flight belongs to a change and a run, neither restored.
                (a.UpdateState, a.UpdateRequestedAt, a.UpdateRequestedBy, a.UpdateTargetVersion, a.UpdateChangeId, a.UpdateDetail) =
                    (null, null, null, null, null, null);
                (a.UpdatePaused, a.UpdateRevert, a.UpdateResourceId, a.UpdateHold, a.UpdateHoldAttemptId) = (false, false, null, null, null);
                (a.UpdateReleasedAt, a.UpdateBaselineConnection, a.UpdateFailure) = (null, null, null);
            },
        },
        new BackupSection<UptimeCheck>("uptime-checks", "The last answer of each uptime check, so the first answer after a restore is told only if it turned."),
        new BackupSection<ServiceIcon>("service-icons", "The icon chosen or uploaded for each service."),
        // Delivery state is reset after the restore, from the manifest: notifications are not restored.
        new BackupSection<WebhookState>("webhook", "The webhook's kinds and state; its URL and secret are system/ keys.") { SecretsOnly = true },
        // Its passphrase and an S3 bucket's secret key are system/ keys, kept or left out as the others are.
        new BackupSection<BackupSchedule>("backup-schedule", "When backups are taken by themselves, where they go, and how many are kept.")
        {
            OnRestore = (s, scope) =>
            {
                // Off, so a restored copy, a rehearsal beside the original say, never starts writing to the same share by itself.
                scope.ScheduleTurnedOff |= s.Enabled;
                s.Enabled = false;
                (s.ChangedAt, s.ChangedBy) = (scope.Now, "restore");
                // How the original's last backups went, and the files it wrote, are not this installation's.
                (s.LastAttemptAt, s.LastSuccessAt, s.LastSuccessFile, s.LastPruneWarning) = (null, null, null, null);
                (s.LastFailureAt, s.LastFailureCode, s.LastFailureDetail, s.ConsecutiveFailures) = (null, null, null, 0);
            },
        },
    ];

    /// <summary>What a backup leaves out, and why.</summary>
    public static readonly IReadOnlyDictionary<Type, string> Excluded = new Dictionary<Type, string>
    {
        [typeof(DefinitionRevision)] = "Read from Git again by the first sync.",
        [typeof(RevisionIssues)] = "Belongs to revisions, which are read again.",
        [typeof(RepositoryDraft)] = "Its files live on a ref in the Git mirror on the data volume, which a backup does not hold.",
        [typeof(ResourceChange)] = "History of UI edits; their commits are in Git.",
        [typeof(GeneratedValue)] = "Cleanup bookkeeping of a deploy's change, which is not restored; the values are store versions, which are.",
        [typeof(Run)] = "Run history. In-flight work is listed in the manifest and never restored or replayed.",
        [typeof(Step)] = "Run history.",
        [typeof(Attempt)] = "Run history.",
        [typeof(ArtifactRecord)] = "Run history; the files are on the data volume.",
        [typeof(ImageBuild)] = "Built images are on the data volume and are built again.",
        [typeof(EnrollmentToken)] = "Short-lived; make a new one.",
        [typeof(SecretResolution)] = "Audit history of releases to attempts, which are not restored.",
        [typeof(Observation)] = "Gathered again by the next observation.",
        [typeof(UptimeBucket)] = "Uptime history.",
        [typeof(Notification)] = "History.",
    };

    /// <summary>The store entries a new server makes by itself before anyone signs in. A restore replaces them.</summary>
    public static readonly IReadOnlyList<string> ServerMadeKeys = ["system/agent-ca/key", "system/agent-ca/certificate"];

    public static BackupSection? Find(string name) => Included.FirstOrDefault(s => s.Name == name);

    /// <summary>
    /// The included entities and their properties, as a backup writes them, one section a line. A change to it is a change to
    /// the format: bump <see cref="BackupCipher.FormatVersion"/> and bring older rows forward in <see cref="BackupSection.Upgrade"/>.
    /// </summary>
    public static string Shape(IModel model) =>
        string.Join('\n', Included.Select(s => $"{s.Name}: {string.Join(", ", s.Fields(model).Select(f => $"{f.Name} {f.TypeName}"))}"));
}

/// <summary>How a section's encrypted value is opened at export and sealed again at restore, under the same context the store uses.</summary>
public sealed record BackupSeal<T>(Func<T, string> Context, Func<T, (byte[] Ciphertext, byte[] WrappedKey)> Get, Action<T, (byte[] Ciphertext, byte[] WrappedKey)> Set);

public abstract class BackupSection(string name, string reason)
{
    /// <summary>The name of its files in a backup.</summary>
    public string Name { get; } = name;

    public string Reason { get; } = reason;

    public abstract Type EntityType { get; }

    /// <summary>Exists only to point at a <c>system/</c> key: left out of a backup without secrets.</summary>
    public bool SecretsOnly { get; init; }

    /// <summary>The property a sealed value is written under, in place of its ciphertext and wrapped key.</summary>
    public const string ValueField = "Value";

    internal abstract bool Sealed { get; }

    internal sealed record Field(string Name, string TypeName, IProperty? Property);

    /// <summary>What each row holds, in the order it is written: the entity's properties by name, a sealed value's plaintext in place of its ciphertext.</summary>
    internal IReadOnlyList<Field> Fields(IModel model)
    {
        var entity = model.FindEntityType(EntityType) ?? throw new InvalidOperationException($"{EntityType.Name} is not in the model.");
        var fields = entity.GetProperties()
            .Where(p => !Sealed || p.Name is not (nameof(StoreVersion.Ciphertext) or nameof(StoreVersion.WrappedKey)))
            .Select(p => p.PropertyInfo is null
                ? throw new InvalidOperationException($"{EntityType.Name}.{p.Name} is a shadow property; a backup writes CLR properties only.")
                : new Field(p.Name, TypeName(p.ClrType) + (p.IsNullable && !p.ClrType.IsValueType ? "?" : ""), p))
            .ToList();
        if (Sealed)
            fields.Add(new Field(ValueField, "Byte[] (plaintext)", null));
        return fields.OrderBy(f => f.Name, StringComparer.Ordinal).ToList();
    }

    private static string TypeName(Type type) =>
        Nullable.GetUnderlyingType(type) is { } inner ? TypeName(inner) + "?"
        : type.IsArray ? TypeName(type.GetElementType()!) + "[]"
        : type.IsGenericType ? $"{type.Name[..type.Name.IndexOf('`')]}<{string.Join(", ", type.GetGenericArguments().Select(TypeName))}>"
        : type.Name;

    /// <summary>
    /// Brings a row written in an older format to this one. Format 1 is the first, so nothing is brought forward yet; a later
    /// format adds its steps here, one format at a time, and keeps reading every older one.
    /// </summary>
    internal static JsonObject Upgrade(int formatVersion, string section, JsonObject row) => formatVersion switch
    {
        BackupCipher.FormatVersion => row,
        _ => throw new BackupException(BackupFailures.NewerFormat, $"Rows of format {formatVersion} cannot be read by this release."),
    };

    internal abstract IAsyncEnumerable<object> ReadAsync(OctopushyDb db, BackupExportScope scope, CancellationToken ct);

    internal abstract JsonObject Write(object row, IModel model, Envelope envelope);

    internal abstract object Read(JsonObject row, IModel model, Envelope envelope);

    internal abstract void Restore(object row, BackupRestoreScope scope);

    internal abstract void Add(OctopushyDb db, object row);

    protected static readonly JsonSerializerOptions Json = new() { NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.Strict };
}

public sealed class BackupSection<T>(string name, string reason) : BackupSection(name, reason) where T : class
{
    public override Type EntityType => typeof(T);

    public BackupSeal<T>? Seal { get; init; }

    /// <summary>What a restore changes on a row, with why at the registry.</summary>
    public Action<T, BackupRestoreScope>? OnRestore { get; init; }

    internal override bool Sealed => Seal is not null;

    internal override IAsyncEnumerable<object> ReadAsync(OctopushyDb db, BackupExportScope scope, CancellationToken ct)
    {
        var query = db.Set<T>().AsNoTracking();
        return (scope.FilterFor<T>(db)?.Invoke(query) ?? query).AsAsyncEnumerable().Cast<object>();
    }

    internal override JsonObject Write(object row, IModel model, Envelope envelope)
    {
        var entity = (T)row;
        var json = new JsonObject();
        foreach (var field in Fields(model))
        {
            if (field.Property is null)
            {
                var (ciphertext, wrapped) = Seal!.Get(entity);
                json[field.Name] = JsonSerializer.SerializeToNode(envelope.Open(ciphertext, wrapped, Seal.Context(entity)), Json);
            }
            else
            {
                json[field.Name] = JsonSerializer.SerializeToNode(field.Property.PropertyInfo!.GetValue(entity), field.Property.ClrType, Json);
            }
        }

        return json;
    }

    internal override object Read(JsonObject row, IModel model, Envelope envelope)
    {
        var fields = Fields(model);
        if (row.Count != fields.Count || fields.Any(f => !row.ContainsKey(f.Name)))
            throw new BackupException(BackupFailures.Corrupt, $"A row of {Name} does not have the fields this format has.");
        var entity = (T)Activator.CreateInstance(typeof(T))!;
        byte[]? value = null;
        foreach (var field in fields)
        {
            if (field.Property is null)
                value = row[field.Name].Deserialize<byte[]>(Json) ?? throw new BackupException(BackupFailures.Corrupt, $"A row of {Name} has no value.");
            else
                field.Property.PropertyInfo!.SetValue(entity, row[field.Name].Deserialize(field.Property.ClrType, Json));
        }

        // Sealed after every other field is set: the context names the row's key and version, or its id.
        if (value is not null)
            Seal!.Set(entity, envelope.Seal(value, Seal.Context(entity)));
        return entity;
    }

    internal override void Restore(object row, BackupRestoreScope scope) => OnRestore?.Invoke((T)row, scope);

    internal override void Add(OctopushyDb db, object row) => db.Set<T>().Add((T)row);
}

/// <summary>What one export decided: whether secrets are in it.</summary>
public sealed class BackupExportScope(bool includeSecrets)
{
    public bool IncludeSecrets { get; } = includeSecrets;

    /// <summary>
    /// The store entries a backup without secrets keeps: plain ones outside <c>system/</c>, and the plain host-key pins of
    /// containers, which hold public fingerprints only and cannot be read again once the run that made the container is gone.
    /// </summary>
    public static readonly Expression<Func<StoreEntry, bool>> KeptWithoutSecrets = e =>
        e.Visibility == Visibilities.Plain && (!e.Key.StartsWith(VariableStore.SystemScope) || e.Key.StartsWith(ContainerHostKeys.Prefix));

    /// <summary>
    /// Without secrets, an allow-list: an entry only when <see cref="KeptWithoutSecrets"/> holds, and a version only when its
    /// entry is kept. Nothing ties a version to its entry by a foreign key, so a version is never kept by default.
    /// </summary>
    internal Func<IQueryable<T>, IQueryable<T>>? FilterFor<T>(OctopushyDb db) where T : class
    {
        if (IncludeSecrets)
            return null;
        var kept = db.StoreEntries.Where(KeptWithoutSecrets).Select(e => e.Key);
        if (typeof(T) == typeof(StoreEntry))
            return q => (IQueryable<T>)((IQueryable<StoreEntry>)q).Where(KeptWithoutSecrets);
        if (typeof(T) == typeof(StoreVersion))
            return q => (IQueryable<T>)((IQueryable<StoreVersion>)q).Where(v => kept.Contains(v.Key));
        return null;
    }
}

/// <summary>What a restore knows while it writes rows, and what it learns from them.</summary>
public sealed class BackupRestoreScope(DateTimeOffset now)
{
    public DateTimeOffset Now { get; } = now;

    /// <summary>The backup's schedule was on, and the restore turned it off.</summary>
    public bool ScheduleTurnedOff { get; set; }
}

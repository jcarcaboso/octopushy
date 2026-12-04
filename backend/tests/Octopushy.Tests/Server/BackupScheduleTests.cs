using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Octopushy.Server.Backups;
using Octopushy.Server.Data;
using Octopushy.Server.Notifications;
using Octopushy.Server.Store;

namespace Octopushy.Tests.Server;

/// <summary>Backups taken on a schedule into a directory, as a NAS share bound into the container would be. See docs/backups.md.</summary>
public class BackupScheduleTests(PostgresFixture postgres) : IClassFixture<PostgresFixture>
{
    private const string Passphrase = "a passphrase for the schedule";
    private const string Username = "fixture-trust";
    private const string Password = "synthetic trust password";
    private const string ScheduleUrl = "/api/system/backup/schedule";

    /// <summary>A day in the future, so nothing else's time is mistaken for it.</summary>
    private static readonly DateTimeOffset Today = new DateTimeOffset(DateTimeOffset.UtcNow.Date, TimeSpan.Zero).AddDays(2);

    private static DateTimeOffset At(int hour, int minute = 0, int day = 0, int second = 0) =>
        Today.AddDays(day).AddHours(hour).AddMinutes(minute).AddSeconds(second);

    /// <summary>A directory for one test, removed after it, read-only or not.</summary>
    private sealed class TempDirectory : IDisposable
    {
        public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "octopushy-backups-" + Guid.NewGuid().ToString("N"));

        public TempDirectory(bool create = true)
        {
            if (create)
                Directory.CreateDirectory(Path);
        }

        public string[] Names() => Directory.GetFileSystemEntries(Path).Select(System.IO.Path.GetFileName).Order(StringComparer.Ordinal).ToArray()!;

        public void Dispose()
        {
            if (!Directory.Exists(Path))
                return;
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(Path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            Directory.Delete(Path, recursive: true);
        }
    }

    private static Task<ServerHarness> StartAsync(PostgresFixture postgres, string directory, TimeProvider? clock = null, bool requireMarker = false) =>
        ServerHarness.StartAsync(postgres, withSecrets: false, clock: clock, settings: new()
        {
            ["Octopushy:Backups:Directory"] = directory,
            ["Octopushy:Backups:DestinationLabel"] = "nfs nas.test:/export/octopushy",
            ["Octopushy:Backups:RequireMarker"] = requireMarker ? "true" : "false",
        });

    private static object Settings(bool enabled = true, string schedule = "0 3 * * *", int keep = 14, string? passphrase = Passphrase,
        string password = Password, bool includeSecrets = true, string? timezone = null) =>
        new { enabled, schedule, includeSecrets, keep, passphrase, password, timezone };

    private static async Task SaveAsync(HttpClient client, object settings) =>
        (await client.PutAsJsonAsync(ScheduleUrl, settings)).EnsureSuccessStatusCode();

    private static Task<BackupSchedule> ScheduleAsync(ServerHarness server) => server.QueryAsync(db => db.BackupSchedules.AsNoTracking().SingleAsync());

    private static Task TickAsync(ServerHarness server) => server.Services.GetRequiredService<ScheduledBackups>().TickAsync(CancellationToken.None);

    private static string Id(ServerHarness server) => server.Services.GetRequiredService<InstallationId>().Value;

    private static async Task<BackupManifest> RestoreAsync(ServerHarness server, string file, string passphrase = Passphrase)
    {
        await using var scope = server.Services.CreateAsyncScope();
        await using var input = File.OpenRead(file);
        await using var content = await BackupCipher.OpenAsync(input, passphrase, CancellationToken.None);
        return await scope.ServiceProvider.GetRequiredService<SystemBackups>().RestoreAsync(content, CancellationToken.None);
    }

    [Fact]
    public async Task A_backup_is_taken_at_its_time_and_restores_with_the_stored_passphrase()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        await SaveAsync(await server.SignedInClientAsync(), Settings(keep: 3));

        // A time before the schedule was saved is not owed, and nothing is due before 03:00.
        await TickAsync(server);
        clock.Now = At(2, 59, day: 1);
        await TickAsync(server);
        Assert.Empty(directory.Names());

        clock.Now = At(3, 0, day: 1, second: 4);
        await TickAsync(server);
        var name = $"octopushy-{Id(server)}-{At(3, 0, day: 1, second: 4).UtcDateTime:yyyyMMdd-HHmmss}.opyb";
        Assert.Equal([name], directory.Names());
        var file = Path.Combine(directory.Path, name);
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(file));
        var schedule = await ScheduleAsync(server);
        Assert.Equal((name, At(3, 0, day: 1, second: 4), 0, (string?)null), (schedule.LastSuccessFile, schedule.LastSuccessAt, schedule.ConsecutiveFailures, schedule.LastFailureCode));
        // A backup the schedule takes is not told: only the change of schedule is.
        Assert.Equal([NotificationKinds.BackupScheduleChanged], await server.QueryAsync(db => db.Notifications.Select(n => n.Kind).ToListAsync()));

        // The same time is not taken twice.
        clock.Now = At(3, 1, day: 1);
        await TickAsync(server);
        Assert.Single(directory.Names());

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var manifest = await RestoreAsync(target, file);
        Assert.Equal((ScheduledBackups.ScheduleUser, true), (manifest.CreatedBy, manifest.IncludesSecrets));
        Assert.Single(await target.QueryAsync(db => db.Users.ToListAsync()));
    }

    [Fact]
    public async Task A_time_missed_while_the_server_was_down_is_caught_up_once()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        await SaveAsync(await server.SignedInClientAsync(), Settings());

        // Down for three of its times: one backup on start, not three.
        clock.Now = At(10, day: 3);
        await TickAsync(server);
        await TickAsync(server);
        clock.Now = At(10, 1, day: 3);
        await TickAsync(server);
        Assert.Single(directory.Names());

        // Started again: the last backup is newer than the last time, so nothing is owed.
        await server.RestartFixtureAsync();
        await TickAsync(server);
        Assert.Single(directory.Names());

        clock.Now = At(3, day: 4);
        await TickAsync(server);
        Assert.Equal(2, directory.Names().Length);
    }

    [Fact]
    public async Task Retention_keeps_the_newest_of_this_installations_backups_and_touches_nothing_else()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        var id = Id(server);
        var mine = new[] { $"octopushy-{id}-20200101-000000.opyb", $"octopushy-{id}-20200102-000000.opyb", $"octopushy-{id}-20200103-000000.opyb" };
        // Another installation's backups, a rehearsal beside the original, say; a downloaded one; and what is not a backup at all.
        var others = new[]
        {
            "octopushy-0123456789ab-20190101-000000.opyb", "octopushy-0123456789ab-20190101-000000.opyb.partial",
            "octopushy-20190101-000000.opyb", "notes.txt", $"octopushy-{id}-2020.opyb", $"x-octopushy-{id}-20200101-000000.opyb",
        };
        foreach (var name in mine.Concat(others))
            await File.WriteAllTextAsync(Path.Combine(directory.Path, name), "not a backup");
        // What a run of this installation that stopped half way left.
        await File.WriteAllTextAsync(Path.Combine(directory.Path, $"octopushy-{id}-20200104-000000.opyb.partial"), "half");
        var console = await server.SignedInClientAsync();
        await SaveAsync(console, Settings(keep: 2));

        clock.Now = At(3, day: 1);
        await TickAsync(server);
        var taken = $"octopushy-{id}-{At(3, day: 1).UtcDateTime:yyyyMMdd-HHmmss}.opyb";
        Assert.Equal(others.Append(taken).Append(mine[2]).Order(StringComparer.Ordinal), directory.Names());

        clock.Now = At(12, day: 1);
        var shown = (await server.Services.GetRequiredService<ScheduledBackups>().InspectAsync(CancellationToken.None));
        Assert.Equal([taken, mine[2]], shown.Files.Select(f => f.Name));
        Assert.Equal(4, shown.OtherFiles);
        Assert.Equal(BackupDestinationStates.Available, shown.Destination.State);
        Assert.NotNull(shown.Destination.FreeBytes);
    }

    [Fact]
    public async Task A_backup_that_fails_while_it_is_written_leaves_no_partial_file_and_is_told()
    {
        using var directory = new TempDirectory();
        await using var server = await StartAsync(postgres, directory.Path);
        await server.SetSecretAsync("lab/broken", "a value");
        await server.WithDbAsync(db => db.Database.ExecuteSqlRawAsync("UPDATE store_versions SET ciphertext = '\\x00'::bytea WHERE key = 'lab/broken'"));
        await SaveAsync(await server.SignedInClientAsync(), Settings());

        var scheduled = server.Services.GetRequiredService<ScheduledBackups>();
        Assert.True(scheduled.TryStartNow(Username));
        await scheduled.RunNowTask;

        Assert.Empty(directory.Names());
        Assert.Empty(Directory.GetFiles(Path.Combine(server.DataDirectory, "backup-staging")));
        var schedule = await ScheduleAsync(server);
        Assert.Equal((BackupScheduleFailures.ExportFailed, 1, (string?)null), (schedule.LastFailureCode, schedule.ConsecutiveFailures, schedule.LastSuccessFile));
        Assert.StartsWith("Reading the backup from the database failed (", schedule.LastFailureDetail);
        // A person started it: the failure says so, and no backup is told as taken.
        var told = await server.QueryAsync(db => db.Notifications.Where(n => n.Kind != NotificationKinds.BackupScheduleChanged).ToListAsync());
        Assert.Equal("Backup failed: the backup could not be read from the database", Assert.Single(told).Title);
        Assert.False(scheduled.Running);
    }

    [Fact]
    public async Task Names_dated_ahead_of_the_clock_never_push_out_the_backup_just_written()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock, requireMarker: false);
        var id = Id(server);
        // Planted, or written by a clock that ran ahead: anyone who can write to the share sees the id.
        string[] ahead = [$"octopushy-{id}-20990101-000000.opyb", $"octopushy-{id}-20990102-000000.opyb"];
        string[] old = [$"octopushy-{id}-20200101-000000.opyb", $"octopushy-{id}-20200102-000000.opyb"];
        foreach (var name in ahead.Concat(old))
            await File.WriteAllTextAsync(Path.Combine(directory.Path, name), "planted");
        await SaveAsync(await server.SignedInClientAsync(), Settings(keep: 2));

        clock.Now = At(3, day: 1);
        await TickAsync(server);
        var taken = $"octopushy-{id}-{At(3, day: 1).UtcDateTime:yyyyMMdd-HHmmss}.opyb";
        Assert.Equal(ahead.Append(taken).Append(old[1]).Order(StringComparer.Ordinal), directory.Names());
        Assert.Equal(taken, (await ScheduleAsync(server)).LastSuccessFile);
        var shown = await server.Services.GetRequiredService<ScheduledBackups>().InspectAsync(CancellationToken.None);
        Assert.Equal([taken, old[1]], shown.Files.Select(f => f.Name));
        Assert.Contains("2 files carry this installation's id with a time ahead", shown.Destination.Detail);
    }

    [Fact]
    public async Task The_backup_just_written_is_kept_even_when_a_newer_name_counts()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        var id = Id(server);
        // Two minutes ahead: within what clocks may differ by, so it counts, and it sorts before the new backup.
        var near = $"octopushy-{id}-{At(3, 2, day: 1).UtcDateTime:yyyyMMdd-HHmmss}.opyb";
        await File.WriteAllTextAsync(Path.Combine(directory.Path, near), "from a clock a little ahead");
        await SaveAsync(await server.SignedInClientAsync(), Settings(keep: 1));

        clock.Now = At(3, day: 1);
        await TickAsync(server);
        var taken = $"octopushy-{id}-{At(3, day: 1).UtcDateTime:yyyyMMdd-HHmmss}.opyb";
        Assert.Equal([taken], directory.Names());
    }

    [Fact]
    public async Task An_unexpected_failure_is_recorded_and_told_without_what_it_was_reading()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        await SaveAsync(await server.SignedInClientAsync(), Settings());
        await server.WithDbAsync(db => db.Database.ExecuteSqlAsync(
            $"UPDATE store_versions SET ciphertext = '\\x00'::bytea WHERE key = {ScheduledBackups.PassphraseKey}"));

        clock.Now = At(3, day: 1);
        await TickAsync(server);
        Assert.Empty(directory.Names());
        var schedule = await ScheduleAsync(server);
        Assert.Equal((BackupScheduleFailures.Unexpected, 1, At(3, day: 1), At(3, day: 1)),
            (schedule.LastFailureCode, schedule.ConsecutiveFailures, schedule.LastFailureAt, schedule.LastAttemptAt));
        Assert.StartsWith("An unexpected ", schedule.LastFailureDetail);
        Assert.DoesNotContain(Passphrase, schedule.LastFailureDetail);
        var told = await server.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupFailed));
        Assert.Equal("Scheduled backup failed: an unexpected error", told.Title);
        Assert.Equal(schedule.LastFailureDetail, told.Body);
    }

    [Fact]
    public async Task A_scheduled_backup_waits_for_a_download_before_its_export()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        await SaveAsync(await server.SignedInClientAsync(), Settings());
        var gate = server.Services.GetRequiredService<BackupGate>();

        clock.Now = At(3, day: 1);
        Assert.True(gate.TryEnter());
        Task tick;
        try
        {
            tick = TickAsync(server);
            await Task.Delay(TimeSpan.FromMilliseconds(500));
            Assert.False(tick.IsCompleted);
            Assert.Empty(directory.Names());
        }
        finally
        {
            gate.Release();
        }

        await tick.WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Single(directory.Names());
    }

    [Fact]
    public async Task After_a_failed_time_and_a_restart_the_time_is_caught_up()
    {
        using var directory = new TempDirectory(create: false);
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        await SaveAsync(await server.SignedInClientAsync(), Settings());
        clock.Now = At(3, day: 1);
        await TickAsync(server);
        Assert.Equal(BackupScheduleFailures.DirectoryMissing, (await ScheduleAsync(server)).LastFailureCode);

        // The share is up, and the server starts again: the last backup that succeeded is older than the time it failed.
        Directory.CreateDirectory(directory.Path);
        clock.Now = At(10, day: 1);
        await server.RestartFixtureAsync();
        await TickAsync(server);
        Assert.Single(directory.Names());
        await TickAsync(server);
        Assert.Single(directory.Names());
    }

    [Fact]
    public async Task A_time_in_the_hour_the_clocks_skip_runs_as_they_jump()
    {
        using var directory = new TempDirectory();
        // Europe/Madrid goes from 02:00 to 03:00 on the last Sunday of March: 2027-03-28, at 01:00 UTC.
        var jump = new DateTimeOffset(2027, 3, 28, 1, 0, 0, TimeSpan.Zero);
        var clock = new TestClock { Now = jump.AddHours(-22) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        await SaveAsync(await server.SignedInClientAsync(), Settings(schedule: "30 2 * * *", timezone: "Europe/Madrid"));
        Assert.Equal(jump, ScheduledBackups.NextRun(await ScheduleAsync(server)));

        clock.Now = jump.AddSeconds(-1);
        await TickAsync(server);
        Assert.Empty(directory.Names());
        clock.Now = jump;
        await TickAsync(server);
        Assert.Equal([$"octopushy-{Id(server)}-20270328-010000.opyb"], directory.Names());
        // Once: the next is 02:30 the day after, in summer time.
        Assert.Equal(new DateTimeOffset(2027, 3, 29, 0, 30, 0, TimeSpan.Zero), ScheduledBackups.NextRun(await ScheduleAsync(server)));
    }

    [Fact]
    public async Task Changing_only_what_is_kept_forgives_no_time_that_is_owed()
    {
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(23) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        var console = await server.SignedInClientAsync();
        await SaveAsync(console, Settings());
        var saved = (await ScheduleAsync(server)).ChangedAt;

        // 03:00 passed with the server down; then someone changes how many are kept, and the passphrase.
        clock.Now = At(3, 30, day: 1);
        await SaveAsync(console, Settings(keep: 30, passphrase: "another passphrase for it"));
        Assert.Equal(saved, (await ScheduleAsync(server)).ChangedAt);
        await TickAsync(server);
        Assert.Single(directory.Names());
    }

    [Fact]
    public async Task A_missing_or_read_only_directory_fails_with_its_code_and_is_told()
    {
        using var directory = new TempDirectory(create: false);
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock);
        var scheduled = server.Services.GetRequiredService<ScheduledBackups>();
        await SaveAsync(await server.SignedInClientAsync(), Settings());
        Assert.Equal(BackupDestinationStates.Missing, (await scheduled.InspectAsync(CancellationToken.None)).Destination.State);

        clock.Now = At(3, day: 1);
        await TickAsync(server);
        var schedule = await ScheduleAsync(server);
        Assert.Equal((BackupScheduleFailures.DirectoryMissing, 1, At(3, day: 1)), (schedule.LastFailureCode, schedule.ConsecutiveFailures, schedule.LastFailureAt));
        // The server never makes it, nor its parents.
        Assert.False(Directory.Exists(directory.Path));

        // Checking whether it is writable leaves nothing behind.
        Directory.CreateDirectory(directory.Path);
        Assert.Equal(BackupDestinationStates.Available, (await scheduled.InspectAsync(CancellationToken.None)).Destination.State);
        Assert.Empty(directory.Names());

        // Root writes anywhere, so a read-only directory reads as one only to another user.
        if (!OperatingSystem.IsWindows() && !Environment.IsPrivilegedProcess)
        {
            File.SetUnixFileMode(directory.Path, UnixFileMode.UserRead | UnixFileMode.UserExecute);
            Assert.Equal(BackupDestinationStates.NotWritable, (await scheduled.InspectAsync(CancellationToken.None)).Destination.State);
            clock.Now = At(3, day: 2);
            await TickAsync(server);
            schedule = await ScheduleAsync(server);
            Assert.Equal((BackupScheduleFailures.NotWritable, 2), (schedule.LastFailureCode, schedule.ConsecutiveFailures));
            Assert.Empty(directory.Names());
        }

        var told = await server.QueryAsync(db => db.Notifications.Where(n => n.Kind == NotificationKinds.BackupFailed).OrderBy(n => n.Id).Select(n => n.Title).ToListAsync());
        Assert.Equal("Scheduled backup failed: the directory is missing", told[0]);
        if (told.Count > 1)
            Assert.Equal(["Scheduled backup failed: the directory is not writable"], told.Skip(1));
    }

    [Fact]
    public async Task Without_its_marker_the_directory_is_a_share_that_is_not_mounted_and_nothing_is_written_or_deleted()
    {
        // The empty folder an optional bind mount leaves when the NAS is down, holding what an earlier mount left visible.
        using var directory = new TempDirectory();
        var clock = new TestClock { Now = At(12) };
        await using var server = await StartAsync(postgres, directory.Path, clock, requireMarker: true);
        var id = Id(server);
        string[] old = [$"octopushy-{id}-20200101-000000.opyb", $"octopushy-{id}-20200102-000000.opyb.partial"];
        foreach (var name in old)
            await File.WriteAllTextAsync(Path.Combine(directory.Path, name), "old");
        var scheduled = server.Services.GetRequiredService<ScheduledBackups>();
        await SaveAsync(await server.SignedInClientAsync(), Settings(keep: 1));

        var shown = await scheduled.InspectAsync(CancellationToken.None);
        Assert.Equal(BackupDestinationStates.Missing, shown.Destination.State);
        Assert.Contains("not mounted", shown.Destination.Detail);
        clock.Now = At(3, day: 1);
        await TickAsync(server);
        Assert.Equal(old.Order(StringComparer.Ordinal), directory.Names());
        var schedule = await ScheduleAsync(server);
        Assert.Equal((BackupScheduleFailures.NotMounted, 1, (string?)null), (schedule.LastFailureCode, schedule.ConsecutiveFailures, schedule.LastSuccessFile));
        Assert.Equal("Scheduled backup failed: the share is not mounted",
            (await server.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupFailed))).Title);

        // The share is up: the backup is written, retention runs, and the marker stays.
        await File.WriteAllTextAsync(Path.Combine(directory.Path, BackupFiles.MarkerName), "");
        Assert.Equal(BackupDestinationStates.Available, (await scheduled.InspectAsync(CancellationToken.None)).Destination.State);
        clock.Now = At(3, day: 2);
        await TickAsync(server);
        var taken = $"octopushy-{id}-{At(3, day: 2).UtcDateTime:yyyyMMdd-HHmmss}.opyb";
        Assert.Equal(new[] { BackupFiles.MarkerName, taken }.Order(StringComparer.Ordinal), directory.Names());
        Assert.Equal(taken, (await ScheduleAsync(server)).LastSuccessFile);
    }

    [Fact]
    public async Task An_empty_destination_label_is_none()
    {
        using var directory = new TempDirectory();
        await using var server = await ServerHarness.StartAsync(postgres, withSecrets: false, settings: new()
        {
            ["Octopushy:Backups:Directory"] = directory.Path,
            ["Octopushy:Backups:DestinationLabel"] = "",
        });
        Assert.Null((await server.Services.GetRequiredService<ScheduledBackups>().InspectAsync(CancellationToken.None)).Destination.Label);
    }

    [Fact]
    public async Task A_restore_turns_the_schedule_off_and_keeps_its_own_installation_id()
    {
        using var directory = new TempDirectory();
        await using var source = await StartAsync(postgres, directory.Path);
        await SaveAsync(await source.SignedInClientAsync(), Settings(keep: 5));
        var scheduled = source.Services.GetRequiredService<ScheduledBackups>();
        Assert.True(scheduled.TryStartNow(Username));
        await scheduled.RunNowTask;
        var file = Path.Combine(directory.Path, Assert.Single(directory.Names()));

        // A rehearsal beside the original, writing to the same directory.
        await using var target = await StartAsync(postgres, directory.Path);
        var targetId = Id(target);
        Assert.NotEqual(Id(source), targetId);
        await RestoreAsync(target, file);
        await target.RestartFixtureAsync();
        Assert.Equal(targetId, Id(target));
        Assert.Equal(targetId, (await File.ReadAllTextAsync(Path.Combine(target.DataDirectory, "installation-id"))).Trim());

        var schedule = await ScheduleAsync(target);
        Assert.Equal((false, 5, "restore", (string?)null, (DateTimeOffset?)null), (schedule.Enabled, schedule.Keep, schedule.ChangedBy, schedule.LastSuccessFile, schedule.LastAttemptAt));
        var restored = await target.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.SystemRestored));
        Assert.Contains("Scheduled backups are turned off", restored.Body);
        // With secrets, the passphrase comes along, so turning it on again needs none.
        using var console = target.CreateClient();
        (await console.PostAsJsonAsync("/api/auth/login", new { username = Username, password = Password })).EnsureSuccessStatusCode();
        var shown = (await console.GetFromJsonAsync<JsonObject>(ScheduleUrl))!;
        Assert.True(shown["passphraseSet"]!.GetValue<bool>());
        Assert.False(shown["enabled"]!.GetValue<bool>());
        // The original's backup is another installation's here, and the restored one never prunes it.
        Assert.Empty(shown["files"]!.AsArray());
        Assert.Equal(1, shown["otherFiles"]!.GetValue<int>());
    }

    [Fact]
    public async Task A_backup_without_secrets_leaves_the_passphrase_out()
    {
        using var directory = new TempDirectory();
        await using var source = await StartAsync(postgres, directory.Path);
        await SaveAsync(await source.SignedInClientAsync(), Settings(includeSecrets: false));
        var scheduled = source.Services.GetRequiredService<ScheduledBackups>();
        Assert.True(scheduled.TryStartNow(Username));
        await scheduled.RunNowTask;

        await using var target = await ServerHarness.StartAsync(postgres, withSecrets: false);
        var manifest = await RestoreAsync(target, Path.Combine(directory.Path, Assert.Single(directory.Names())));
        Assert.Contains(ScheduledBackups.PassphraseKey, manifest.OmittedKeys);
        Assert.False(await target.QueryAsync(db => ScheduledBackups.PassphraseSetAsync(db, CancellationToken.None)));
    }

    [Fact]
    public async Task Only_a_signed_in_operator_who_gives_their_password_changes_the_schedule()
    {
        using var directory = new TempDirectory();
        await using var server = await StartAsync(postgres, directory.Path);
        var console = await server.SignedInClientAsync();
        var created = (await (await console.PostAsJsonAsync("/api/auth/operator-tokens", new { name = "cli", expiresInDays = 30 })).Content
            .ReadFromJsonAsync<JsonObject>())!;
        using var cli = server.CreateClient();
        cli.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", created["token"]!.GetValue<string>());
        Assert.Equal(HttpStatusCode.Unauthorized, (await cli.GetAsync(ScheduleUrl)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await cli.PutAsJsonAsync(ScheduleUrl, Settings())).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await cli.PostAsync(ScheduleUrl + "/run", null)).StatusCode);

        // Nothing saved yet: the defaults, off, and no passphrase.
        var shown = (await console.GetFromJsonAsync<JsonObject>(ScheduleUrl))!;
        Assert.Equal((false, ScheduledBackups.DefaultCron, "UTC", true, 14, false),
            (shown["enabled"]!.GetValue<bool>(), shown["schedule"]!.GetValue<string>(), shown["timezone"]!.GetValue<string>(),
                shown["includeSecrets"]!.GetValue<bool>(), shown["keep"]!.GetValue<int>(), shown["passphraseSet"]!.GetValue<bool>()));
        Assert.Equal((directory.Path, "nfs nas.test:/export/octopushy", BackupDestinationStates.Available),
            (shown["destination"]!["directory"]!.GetValue<string>(), shown["destination"]!["label"]!.GetValue<string>(), shown["destination"]!["state"]!.GetValue<string>()));
        Assert.Null(shown["nextRunAt"]);
        Assert.Equal(HttpStatusCode.BadRequest, (await console.PostAsync(ScheduleUrl + "/run", null)).StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, (await console.PutAsJsonAsync(ScheduleUrl, Settings(password: "not the password"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await console.PutAsJsonAsync(ScheduleUrl, Settings(passphrase: null))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await console.PutAsJsonAsync(ScheduleUrl, Settings(passphrase: "short"))).StatusCode);
        Assert.Equal(0, await server.QueryAsync(db => db.BackupSchedules.CountAsync()));
        Assert.Null(await server.QueryAsync(db => db.StoreEntries.FirstOrDefaultAsync(e => e.Key == ScheduledBackups.PassphraseKey)));

        var saved = await console.PutAsJsonAsync(ScheduleUrl, Settings(schedule: "30 2 * * sun", timezone: "Europe/Madrid", keep: 8));
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        foreach (var body in new[] { await saved.Content.ReadAsStringAsync(), await console.GetStringAsync(ScheduleUrl) })
        {
            Assert.DoesNotContain(Passphrase, body);
            var json = JsonNode.Parse(body)!;
            Assert.True(json["passphraseSet"]!.GetValue<bool>());
            Assert.Equal(("30 2 * * sun", "Europe/Madrid", 8), (json["schedule"]!.GetValue<string>(), json["timezone"]!.GetValue<string>(), json["keep"]!.GetValue<int>()));
            var next = json["nextRunAt"]!.GetValue<DateTimeOffset>();
            Assert.Equal(DayOfWeek.Sunday, TimeZoneInfo.ConvertTime(next, TimeZoneInfo.FindSystemTimeZoneById("Europe/Madrid")).DayOfWeek);
        }

        var told = await server.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupScheduleChanged));
        Assert.Equal($"Scheduled backups set by {Username}, secrets included", told.Title);
        Assert.Contains("The passphrase was changed.", told.Body);
        Assert.Contains(NotificationKinds.BackupScheduleChanged, Webhook.DefaultKinds);
        Assert.Contains(NotificationKinds.BackupFailed, Webhook.DefaultKinds);
        Assert.Equal(1, await server.QueryAsync(async db => (await db.StoreEntries.SingleAsync(e => e.Key == ScheduledBackups.PassphraseKey)).CurrentVersion));
    }

    [Fact]
    public async Task The_upgrade_sends_a_webhook_on_the_old_default_kinds_the_backup_kinds_too()
    {
        await using var db = new OctopushyDb(new DbContextOptionsBuilder<OctopushyDb>()
            .UseNpgsql(await postgres.NewDatabaseAsync()).UseSnakeCaseNamingConvention().Options);
        await db.Database.GetService<IMigrator>().MigrateAsync("20261204103844_ScheduledBackups");
        // Saved by the default, in its order; ticked to the same set, in the order of all kinds; and chosen otherwise.
        // There is one webhook; three rows only test each case.
        await db.Database.ExecuteSqlRawAsync("""
            INSERT INTO webhook (id, enabled, kinds, generation, position, attempts, refusals, dropped, last_delivered, updated_at) VALUES
            (1, true, ARRAY['run-approval', 'run-failed', 'run-uncertain', 'agent-offline', 'agent-online', 'agent-update-failed'], 0, 0, 0, 0, 0, false, now()),
            (2, true, ARRAY['run-failed', 'run-uncertain', 'run-approval', 'agent-offline', 'agent-online', 'agent-update-failed'], 0, 0, 0, 0, 0, false, now()),
            (3, true, ARRAY['run-failed', 'check-down'], 0, 0, 0, 0, 0, false, now());
            """);

        await db.Database.MigrateAsync();
        var kinds = await db.Webhooks.AsNoTracking().OrderBy(w => w.Id).Select(w => w.Kinds).ToListAsync();
        string[] backups = [NotificationKinds.BackupCreated, NotificationKinds.SystemRestored, NotificationKinds.BackupFailed, NotificationKinds.BackupScheduleChanged];
        Assert.Equal(Webhook.DefaultKinds.Order(), kinds[0].Order());
        Assert.Equal(Webhook.DefaultKinds.Order(), kinds[1].Order());
        Assert.Equal(backups, kinds[0][^4..]);
        Assert.Equal(["run-failed", "check-down"], kinds[2]);
    }

    [Theory]
    [InlineData("every day", 14, null)]
    [InlineData("*/30 * * * *", 14, null)]
    [InlineData("0 3 31 2 *", 14, null)]
    [InlineData("0 3 * * *", 14, "Nowhere/Atlantis")]
    [InlineData("0 3 * * *", 0, null)]
    [InlineData("0 3 * * *", 366, null)]
    [InlineData("0 3 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28 1,2,3,4,5,6,7,8,9,10,11,12 *", 14, null)]
    public async Task A_schedule_that_cannot_be_kept_is_refused(string schedule, int keep, string? timezone)
    {
        using var directory = new TempDirectory();
        await using var server = await StartAsync(postgres, directory.Path);
        var console = await server.SignedInClientAsync();
        var response = await console.PutAsJsonAsync(ScheduleUrl, Settings(schedule: schedule, keep: keep, timezone: timezone));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(0, await server.QueryAsync(db => db.BackupSchedules.CountAsync()));
    }

    [Fact]
    public async Task Only_one_backup_is_written_at_a_time()
    {
        using var directory = new TempDirectory();
        await using var server = await StartAsync(postgres, directory.Path);
        var console = await server.SignedInClientAsync();
        await SaveAsync(console, Settings(enabled: false));

        var gate = server.Services.GetRequiredService<BackupGate>();
        Assert.True(gate.TryEnter());
        try
        {
            Assert.True((await console.GetFromJsonAsync<JsonObject>(ScheduleUrl))!["running"]!.GetValue<bool>());
            Assert.Equal(HttpStatusCode.Conflict, (await console.PostAsync(ScheduleUrl + "/run", null)).StatusCode);
            Assert.Equal(HttpStatusCode.Conflict,
                (await console.PostAsJsonAsync("/api/system/backup", new { password = Password, passphrase = Passphrase, includeSecrets = true })).StatusCode);
        }
        finally
        {
            gate.Release();
        }

        Assert.Empty(directory.Names());
        // Run now takes one even while the schedule is off, and is told as a backup someone took.
        Assert.Equal(HttpStatusCode.Accepted, (await console.PostAsync(ScheduleUrl + "/run", null)).StatusCode);
        await server.Services.GetRequiredService<ScheduledBackups>().RunNowTask;
        Assert.Single(directory.Names());
        Assert.Equal($"Backup taken by {Username}, secrets included",
            (await server.QueryAsync(db => db.Notifications.SingleAsync(n => n.Kind == NotificationKinds.BackupCreated))).Title);
        var shown = (await console.GetFromJsonAsync<JsonObject>(ScheduleUrl))!;
        Assert.False(shown["running"]!.GetValue<bool>());
        Assert.Equal(directory.Names()[0], shown["lastRun"]!["successFile"]!.GetValue<string>());
        Assert.Equal(directory.Names()[0], shown["files"]![0]!["name"]!.GetValue<string>());
    }
}

using System.Collections;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Options;
using Octopushy.Server.Agents;
using Octopushy.Server.Options;

namespace Octopushy.Tests.Server;

/// <summary>
/// The attempt log store on its own, with no server or database: what it masks in an attempt's outputs, and how its gate orders
/// writers, a close and a delete. <see cref="AttemptMaskingTests"/> covers what reaches the database and the API.
/// </summary>
public sealed class AttemptLogStoreMaskingTests : IDisposable
{
    private readonly TestRepository _data = new();

    public void Dispose() => _data.Dispose();

    private AttemptLogStore Store() => new(Options.Create(new OctopushyOptions { DataDirectory = _data.Root }));

    public static TheoryData<string> Secrets => new()
    {
        "with \"quotes\" inside",
        @"back\slash\and\\more",
        "angle <brackets> & ampersands",
        "unicode é ü 中文 and a \u0001 control",
        "line one of it\nline two of it\r\nline three",
    };

    [Theory]
    [MemberData(nameof(Secrets))]
    public void Strings_are_masked_as_decoded_and_stay_strings(string secret)
    {
        var logs = Store();
        var attempt = Guid.CreateVersion7();
        logs.RegisterSecrets(attempt, [secret]);

        // As an agent serializes it: every character JSON escapes is escaped, so the raw secret is not in the text.
        var reported = new JsonObject
        {
            ["echo"] = secret,
            ["nested"] = new JsonObject { ["list"] = new JsonArray($"prefix {secret} suffix", "ordinary") },
            ["plain"] = "ordinary output",
            ["count"] = 3,
            ["ok"] = true,
            ["none"] = null,
        }.ToJsonString(new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.Default });
        Assert.DoesNotContain(secret, reported);

        Assert.True(logs.TryMaskOutputs(attempt, reported, out var masked, out var withheld), withheld);
        var outputs = Assert.IsType<JsonObject>(masked);
        Assert.DoesNotContain(secret, AttemptMaskingTests.Decoded(outputs));
        Assert.Equal("***", outputs["echo"]!.GetValue<string>());
        Assert.Equal("prefix *** suffix", outputs["nested"]!["list"]![0]!.GetValue<string>());
        Assert.Equal("ordinary output", outputs["plain"]!.GetValue<string>());
        // Nothing but strings is rewritten: what reads the other values keeps its types.
        Assert.Equal(3, outputs["count"]!.GetValue<int>());
        Assert.True(outputs["ok"]!.GetValue<bool>());
        Assert.True(outputs.ContainsKey("none") && outputs["none"] is null);
        Assert.DoesNotContain(secret, AttemptMaskingTests.Decoded(JsonNode.Parse(outputs.ToJsonString())));
    }

    public static TheoryData<string, string, string> Withheld => new()
    {
        // secret, outputs, why
        { "first-secret", """{"first-secret": 1}""", "a property name" },
        { "first-secret", """{"a": {"x-first-secret-y": 1}}""", "part of a nested property name" },
        { "123456789", """{"port": 123456789}""", "a number" },
        { "true", """{"a": [1, {"hasChanges": true}]}""", "true, nested" },
        { "false", """[false]""", "false, in an array" },
        { "null", """{"v": null, "s": "null"}""", "null, nested" },
        { "null", """[1, null]""", "null, in an array" },
        { "null", "null", "a null root" },
        { """{"username":"alice","password":"hunter2"}""", """{"credential": {"password": "hunter2", "username": "alice"}}""", "a whole JSON object, keys in any order" },
        { """["alice","hunter2"]""", """{"pair": ["alice", "hunter2"]}""", "a whole JSON array" },
        { "ab\": \"cd", """{"ab": "cd"}""", "a name and its value, as jsonb prints them" },
        { "ab\":\"cd", """{"ab":"cd"}""", "a name and its value, compact" },
        { "ab\",\"cd", """["ab","cd"]""", "two array values" },
        { "1234", """{"vmid": 12345}""", "part of a number" },
    };

    [Theory]
    [MemberData(nameof(Withheld))]
    public void Outputs_with_a_secret_outside_a_string_are_withheld_whole(string secret, string outputs, string why)
    {
        var logs = Store();
        var attempt = Guid.CreateVersion7();
        logs.RegisterSecrets(attempt, [secret]);
        Assert.False(logs.TryMaskOutputs(attempt, outputs, out var masked, out var withheld), why);
        Assert.Null(masked);
        Assert.Equal(OutputMasking.SecretOutsideStrings, withheld);
    }

    [Theory]
    [InlineData("""{"v": 1e41}""")]
    [InlineData("""{"v": 1e-41}""")]
    [InlineData("""{"v": 1.23456789012345678901234567890123456789012e2}""")]
    [InlineData("""{"a": [{"v": 2.5e+100}]}""")]
    [InlineData("""[1, 1e999999]""")]
    public void Outputs_with_a_number_too_long_to_write_as_the_database_keeps_it_are_withheld(string outputs)
    {
        var logs = Store();
        var attempt = Guid.CreateVersion7();
        logs.RegisterSecrets(attempt, ["unrelated-secret"]);
        Assert.False(logs.TryMaskOutputs(attempt, outputs, out _, out var withheld));
        Assert.Equal(OutputMasking.NumberForm, withheld);

        // Plain numbers are kept as they are written, and an attempt that holds no secret keeps any number.
        Assert.True(logs.TryMaskOutputs(attempt, """{"cpu": 0.0123, "n": 1.50, "neg": -0.5, "zero": 0, "big": 98765098765098765098765}""", out var plain, out _));
        Assert.Equal("""{"cpu":0.0123,"n":1.50,"neg":-0.5,"zero":0,"big":98765098765098765098765}""", plain!.ToJsonString());
        var none = Guid.CreateVersion7();
        logs.RegisterSecrets(none, []);
        Assert.True(logs.TryMaskOutputs(none, outputs, out _, out _));
    }

    [Fact]
    public void Outputs_that_are_not_json_too_deep_or_named_twice_are_withheld_and_large_ones_are_masked_in_linear_time()
    {
        var logs = Store();
        var attempt = Guid.CreateVersion7();
        logs.RegisterSecrets(attempt, ["secret", "other-secret"]);
        foreach (var json in new[] { "not json", """{"a": 1, "a": 2}""", """{"x": {"a": 1, "\u0061": 2}}""", new string('[', 65) + "1" + new string(']', 65) })
        {
            Assert.False(logs.TryMaskOutputs(attempt, json, out _, out var why));
            Assert.Equal(OutputMasking.NotJson, why);
        }

        // Many names that would all mask alike: withheld at the first, with nothing renamed.
        var colliding = new JsonObject();
        for (var i = 0; i < 16384; i++)
            colliding[string.Concat(Enumerable.Range(0, 14).Select(bit => (i & (1 << bit)) != 0 ? "secret" : "***"))] = i;
        var watch = System.Diagnostics.Stopwatch.StartNew();
        Assert.False(logs.TryMaskOutputs(attempt, colliding.ToJsonString(), out _, out _));

        // A large output of many strings and a long one: every secret masked, in time proportional to its size.
        var large = new JsonObject { ["long"] = new string('x', 8 * 1024 * 1024) + "secret" };
        var items = new JsonArray();
        for (var i = 0; i < 100_000; i++)
            items.Add(new JsonObject { ["name"] = $"item {i} other-secret", ["n"] = i });
        large["items"] = items;
        Assert.True(logs.TryMaskOutputs(attempt, large.ToJsonString(), out var masked, out _));
        Assert.InRange(watch.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(20));
        Assert.EndsWith("x***", masked!["long"]!.GetValue<string>());
        Assert.Equal("item 99999 ***", masked["items"]![99_999]!["name"]!.GetValue<string>());
        Assert.Equal(99_999, masked["items"]![99_999]!["n"]!.GetValue<int>());
    }

    [Fact]
    public async Task A_close_between_two_writers_never_lets_a_second_writer_run_beside_the_first()
    {
        var logs = Store();
        var attempt = Guid.CreateVersion7();
        logs.RegisterSecrets(attempt, []);
        await logs.AppendAsync(attempt, 0, [(0, "stdout", "first")], CancellationToken.None);

        // A writer holds the gate. A close, then a second writer, queue behind it in that order: each call reaches the gate's
        // wait before it returns.
        var holding = new BlockingLines("held while writing");
        var first = Task.Run(() => logs.AppendAsync(attempt, 1, holding, CancellationToken.None));
        Assert.True(holding.Entered.Wait(TimeSpan.FromSeconds(10)));
        var closing = logs.CloseAsync(attempt, CancellationToken.None);
        var queued = new BlockingLines("queued behind the close");
        var second = logs.AppendAsync(attempt, 2, queued, CancellationToken.None);
        Assert.False(closing.IsCompleted);
        Assert.False(second.IsCompleted);
        holding.Release.Set();
        await first.WaitAsync(TimeSpan.FromSeconds(10));
        await closing.WaitAsync(TimeSpan.FromSeconds(10));

        // The queued writer now holds the same gate. One that comes after the close waits for it rather than taking another.
        Assert.True(queued.Entered.Wait(TimeSpan.FromSeconds(10)));
        logs.RegisterSecrets(attempt, []);
        var fresh = logs.AppendAsync(attempt, 3, [(0, "stdout", "after the close")], CancellationToken.None);
        Assert.False(fresh.IsCompleted);
        queued.Release.Set();
        await Task.WhenAll(second, fresh).WaitAsync(TimeSpan.FromSeconds(10));

        var lines = await logs.ReadAsync(attempt, -1, 10, CancellationToken.None);
        Assert.Equal([0L, 1L, 2L, 3L], lines.Select(l => l.Sequence));
        // The queued line was masked once the attempt was registered again, with no secrets: what it is masked with is read
        // as the line is written, under the gate. Close then append, with nothing registered, is withheld: see
        // VariableDeletionTests.
        Assert.Equal(["first", "held while writing", "queued behind the close", "after the close"], lines.Select(l => l.Text));

        // Deleting takes the same gate, and a later line starts the log again.
        await logs.DeleteAsync(attempt, CancellationToken.None);
        Assert.Empty(await logs.ReadAsync(attempt, -1, 10, CancellationToken.None));
        logs.RegisterSecrets(attempt, []);
        Assert.Equal(1, await logs.AppendAsync(attempt, 0, [(0, "stdout", "again")], CancellationToken.None));
    }

    /// <summary>One line, handed over only once the test lets the writer go: it holds the gate meanwhile.</summary>
    private sealed class BlockingLines(string text) : IReadOnlyList<(long UnixMs, string Stream, string Text)>
    {
        public ManualResetEventSlim Entered { get; } = new(false);

        public ManualResetEventSlim Release { get; } = new(false);

        public int Count => 1;

        public (long UnixMs, string Stream, string Text) this[int index]
        {
            get
            {
                Entered.Set();
                Release.Wait(TimeSpan.FromSeconds(30));
                return (0, "stdout", text);
            }
        }

        public IEnumerator<(long UnixMs, string Stream, string Text)> GetEnumerator() => throw new NotSupportedException();

        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
}

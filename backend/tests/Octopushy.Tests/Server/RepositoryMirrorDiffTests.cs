using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Octopushy.Server.Git;
using Octopushy.Server.Options;

namespace Octopushy.Tests.Server;

/// <summary>A mirror's diff of two commits under some paths: the repository's own text, file by file, within its limits.</summary>
public sealed class RepositoryMirrorDiffTests : IDisposable
{
    private readonly TestRepository _source = new();
    private readonly TestRepository _data = new();
    private readonly GitCli _git = new(NullLogger<GitCli>.Instance);
    private readonly RepositoryMirror _mirror;

    public RepositoryMirrorDiffTests()
    {
        _mirror = new RepositoryMirror(_git, Options.Create(new OctopushyOptions { DataDirectory = _data.Root }));
    }

    public void Dispose()
    {
        _source.Dispose();
        _data.Dispose();
    }

    private async Task<string> CommitAsync(string message)
    {
        await _git.RunAsync(["add", "-A"], _source.Root);
        await _git.RunAsync(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "--allow-empty", "-m", message],
            _source.Root);
        return await _mirror.FetchAsync(_source.Root, "main", GitCredential.None, default);
    }

    private async Task<string> BaseAsync()
    {
        await _git.RunAsync(["init", "--quiet", "-b", "main", _source.Root]);
        _source.Write("guests/a/guest.yaml", "setup:\n  workflow: dns@1.5\n  inputs:\n    zone: home.arpa");
        _source.Write("guests/a/old.txt", "gone soon");
        _source.Write("guests/b/guest.yaml", "untouched");
        _source.Write("roles/node/logo.png", "PNG\0binary");
        return await CommitAsync("base");
    }

    [Fact]
    public async Task Lists_added_modified_and_deleted_files_under_the_paths_with_their_hunks()
    {
        var from = await BaseAsync();
        _source.Write("guests/a/guest.yaml", "setup:\n  workflow: dns@1.6\n  inputs:\n    zone: home.arpa");
        _source.Delete("guests/a/old.txt");
        _source.Write("guests/a/new.txt", "hello");
        _source.Write("guests/b/guest.yaml", "touched, but not asked for");
        var to = await CommitAsync("change");

        var diff = await _mirror.DiffAsync(from, to, ["guests/a"], default);

        Assert.Equal(0, diff.Omitted);
        Assert.Equal(["guests/a/guest.yaml", "guests/a/new.txt", "guests/a/old.txt"], diff.Files.Select(f => f.Path));
        Assert.Equal([FileDiffStatuses.Modified, FileDiffStatuses.Added, FileDiffStatuses.Deleted], diff.Files.Select(f => f.Status));
        var guest = diff.Files[0];
        Assert.Equal((1, 1, false, false), (guest.Additions, guest.Deletions, guest.Binary, guest.Truncated));
        Assert.Equal("@@ -1,4 +1,4 @@\n setup:\n-  workflow: dns@1.5\n+  workflow: dns@1.6\n   inputs:\n     zone: home.arpa\n", guest.Patch);
        Assert.Equal("@@ -0,0 +1 @@\n+hello\n", diff.Files[1].Patch);
        Assert.Equal("@@ -1 +0,0 @@\n-gone soon\n", diff.Files[2].Patch);
    }

    [Fact]
    public async Task A_binary_file_has_no_patch()
    {
        var from = await BaseAsync();
        _source.Write("roles/node/logo.png", "PNG\0other");
        var to = await CommitAsync("logo");

        var file = Assert.Single((await _mirror.DiffAsync(from, to, ["roles"], default)).Files);
        Assert.True(file.Binary);
        Assert.Null(file.Patch);
    }

    [Fact]
    public async Task A_long_patch_is_cut_at_its_line_limit_and_the_files_past_the_limits_are_counted_or_left_without_text()
    {
        var from = await BaseAsync();
        _source.Write("big/long.txt", string.Join('\n', Enumerable.Range(0, RepositoryMirror.PatchLineLimit + 500)));
        _source.Write("big/wide.txt", new string('x', RepositoryMirror.PatchByteLimit * 2));
        _source.Write("big/zz-small.txt", "small");
        var to = await CommitAsync("big");

        var diff = await _mirror.DiffAsync(from, to, ["big"], default);
        var (longFile, wide, small) = (diff.Files[0], diff.Files[1], diff.Files[2]);
        Assert.True(longFile.Truncated);
        Assert.Equal(RepositoryMirror.PatchLineLimit, longFile.Patch!.TrimEnd('\n').Split('\n').Length);
        Assert.Equal(RepositoryMirror.PatchLineLimit + 500, longFile.Additions);
        // One line longer than the limit: nothing whole of it fits but the hunk header.
        Assert.True(wide.Truncated);
        Assert.True(Encoding.UTF8.GetByteCount(wide.Patch!) <= RepositoryMirror.PatchByteLimit);
        Assert.False(small.Truncated);

        var capped = await _mirror.DiffAsync(from, to, ["big"], default, maxFiles: 2, maxBytes: 100);
        Assert.Equal(2, capped.Files.Count);
        Assert.Equal(1, capped.Omitted);
        Assert.True(capped.Files[0].Truncated);
        Assert.True(capped.Files[1].Truncated);
        Assert.Null(capped.Files[1].Patch);
    }

    [Fact]
    public async Task A_commit_the_mirror_does_not_hold_is_an_empty_diff_and_a_malformed_one_is_refused()
    {
        var from = await BaseAsync();
        var gone = new string('a', 40);

        Assert.Empty((await _mirror.DiffAsync(from, gone, ["guests"], default)).Files);
        Assert.Empty((await _mirror.DiffAsync(from, from, ["guests"], default)).Files);
        await Assert.ThrowsAsync<GitException>(() => _mirror.DiffAsync("--output=/tmp/x", from, ["guests"], default));
    }
}

using System.Text;

namespace Octopushy.Server.Git;

/// <summary>
/// One file of a <see cref="RepositoryDiff"/>. <paramref name="Status"/> is one of <see cref="FileDiffStatuses"/>.
/// <paramref name="Patch"/> is Git's unified diff of the file from its first hunk on, without the header lines, or null for a
/// binary file and for one past the diff's byte budget; <paramref name="Truncated"/> when it was cut short or left out.
/// </summary>
public sealed record FileDiff(string Path, string Status, int Additions, int Deletions, bool Binary, bool Truncated, string? Patch);

/// <summary>The files that differ between two commits under some paths, and how many more there were past the file limit.</summary>
public sealed record RepositoryDiff(IReadOnlyList<FileDiff> Files, int Omitted)
{
    public static readonly RepositoryDiff Empty = new([], 0);
}

public static class FileDiffStatuses
{
    public const string Added = "added";
    public const string Modified = "modified";
    public const string Deleted = "deleted";
}

public sealed partial class RepositoryMirror
{
    /// <summary>The most files a diff lists.</summary>
    public const int DiffFileLimit = 200;

    /// <summary>The most bytes of one file's patch.</summary>
    public const int PatchByteLimit = 64 * 1024;

    /// <summary>The most lines of one file's patch.</summary>
    public const int PatchLineLimit = 2000;

    /// <summary>The most bytes of all the patches of a diff together.</summary>
    public const int DiffByteLimit = 512 * 1024;

    /// <summary>
    /// What changed between two commits under <paramref name="paths"/>, file by file, with each file's unified diff as Git
    /// prints it: three lines of context, no renames, no external diff and no text conversion, so it is the repository's own
    /// text at the two commits. At most <paramref name="maxFiles"/> files and <paramref name="maxBytes"/> bytes of patches;
    /// each patch is cut at <see cref="PatchByteLimit"/> bytes or <see cref="PatchLineLimit"/> lines. Empty when either
    /// commit is gone. The text is the repository's: shown, never interpreted.
    /// </summary>
    public async Task<RepositoryDiff> DiffAsync(string from, string to, IReadOnlyList<string> paths, CancellationToken cancellationToken,
        int maxFiles = DiffFileLimit, int maxBytes = DiffByteLimit)
    {
        CheckCommit(from);
        CheckCommit(to);
        if (from == to || paths.Count == 0)
            return RepositoryDiff.Empty;
        try
        {
            // Literal pathspecs: a file named with a glob character names that file only.
            string[] diff = ["-C", _mirror, "--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
            var statuses = (await _git.RunAsync([.. diff, "--name-status", "-z", from, to, "--", .. paths], cancellationToken: cancellationToken))
                .Split('\0', StringSplitOptions.RemoveEmptyEntries);
            var counts = new Dictionary<string, (int Additions, int Deletions, bool Binary)>(StringComparer.Ordinal);
            foreach (var entry in (await _git.RunAsync([.. diff, "--numstat", "-z", from, to, "--", .. paths], cancellationToken: cancellationToken))
                .Split('\0', StringSplitOptions.RemoveEmptyEntries))
            {
                var fields = entry.Split('\t', 3);
                if (fields.Length < 3)
                    continue;
                var binary = fields[0] == "-";
                counts[fields[2]] = (binary ? 0 : int.Parse(fields[0], System.Globalization.CultureInfo.InvariantCulture),
                    binary ? 0 : int.Parse(fields[1], System.Globalization.CultureInfo.InvariantCulture), binary);
            }

            var total = statuses.Length / 2;
            var files = new List<FileDiff>();
            var budget = maxBytes;
            for (var i = 0; i + 1 < statuses.Length && files.Count < maxFiles; i += 2)
            {
                var path = statuses[i + 1];
                var status = statuses[i] switch { "A" => FileDiffStatuses.Added, "D" => FileDiffStatuses.Deleted, _ => FileDiffStatuses.Modified };
                var (additions, deletions, binary) = counts.GetValueOrDefault(path);
                if (binary)
                {
                    files.Add(new FileDiff(path, status, 0, 0, true, false, null));
                    continue;
                }

                if (budget <= 0)
                {
                    files.Add(new FileDiff(path, status, additions, deletions, false, true, null));
                    continue;
                }

                var limit = Math.Min(PatchByteLimit, budget);
                var (patch, cut) = await PatchAsync(diff, from, to, path, limit, cancellationToken);
                if (patch is null)
                {
                    // Git called it binary after all, such as by an attribute of the repository's.
                    files.Add(new FileDiff(path, status, additions, deletions, true, false, null));
                    continue;
                }

                // A patch cut by what was left of the whole diff's bytes leaves nothing for the next.
                budget = cut && limit == budget ? 0 : budget - Encoding.UTF8.GetByteCount(patch);
                files.Add(new FileDiff(path, status, additions, deletions, false, cut, patch));
            }

            return new RepositoryDiff(files, total - files.Count);
        }
        catch (GitException)
        {
            return RepositoryDiff.Empty;
        }
    }

    /// <summary>
    /// One file's hunks, at most <paramref name="maxBytes"/> bytes and <see cref="PatchLineLimit"/> lines; empty for a file
    /// with no lines, such as a new empty one, and null when Git shows it as binary.
    /// </summary>
    private async Task<(string? Patch, bool Cut)> PatchAsync(string[] diff, string from, string to, string path, int maxBytes,
        CancellationToken cancellationToken)
    {
        var buffer = new FirstBytes(maxBytes);
        var cut = false;
        try
        {
            // Git is stopped once the patch is past what is kept: a huge file is never read whole.
            var error = await _git.RunToStreamAsync([.. diff, "--unified=3", from, to, "--", path], buffer, cancellationToken: cancellationToken);
            if (error is not null)
                throw new GitException(error);
        }
        catch (FirstBytes.FullException)
        {
            cut = true;
        }

        var bytes = buffer.ToArray();
        // A patch cut short ends at its last whole line, so no character is split.
        var length = cut ? Array.LastIndexOf(bytes, (byte)'\n') + 1 : bytes.Length;
        var text = Encoding.UTF8.GetString(bytes, 0, length);
        var lines = text.Split('\n');
        // Git's own header lines come first, each one line: it quotes a path with a line break in it.
        var start = Array.FindIndex(lines, line => line.StartsWith("@@", StringComparison.Ordinal));
        if (start < 0)
            return lines.Any(line => line.StartsWith("Binary files ", StringComparison.Ordinal)) ? (null, false) : ("", cut);
        var kept = lines[start..];
        if (kept.Length > 0 && kept[^1].Length == 0)
            kept = kept[..^1];
        if (kept.Length > PatchLineLimit)
        {
            kept = kept[..PatchLineLimit];
            cut = true;
        }

        return (string.Join('\n', kept) + "\n", cut);
    }

    /// <summary>Keeps the first <paramref name="max"/> bytes written to it, and refuses the write that goes past them.</summary>
    private sealed class FirstBytes(int max) : Stream
    {
        private readonly MemoryStream _kept = new();

        public sealed class FullException() : IOException("The patch is longer than what is kept of it.");

        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => _kept.Length;
        public override long Position { get => _kept.Length; set => throw new NotSupportedException(); }

        public byte[] ToArray() => _kept.ToArray();

        public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));

        public override void Write(ReadOnlySpan<byte> buffer)
        {
            var room = max - (int)_kept.Length;
            _kept.Write(buffer[..Math.Min(room, buffer.Length)]);
            if (buffer.Length > room)
                throw new FullException();
        }

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            Write(buffer.Span);
            return ValueTask.CompletedTask;
        }

        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override void Flush()
        {
        }

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
    }
}

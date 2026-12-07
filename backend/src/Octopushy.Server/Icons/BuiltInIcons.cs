using System.Collections.Frozen;
using System.IO.Compression;
using System.Text;

namespace Octopushy.Server.Icons;

/// <summary>
/// The logos Octopushy ships, so a service has one with no setup: the standard-colour SVG of each icon of selfh.st/icons,
/// in an archive that scripts/builtin-icons.sh builds and this assembly embeds. Nothing is loaded from another host. A
/// file of the icons directory with the same name stands in for a built-in one. See docs/service-icons.md.
/// </summary>
public sealed class BuiltInIcons : IDisposable
{
    private const string Resource = "builtin-icons.zip";

    // Reading an entry moves the archive's one stream.
    private readonly Lock _lock = new();
    private readonly ZipArchive _archive;
    private readonly FrozenDictionary<string, ZipArchiveEntry> _entries;
    private readonly FrozenDictionary<string, string> _byKey;

    public BuiltInIcons()
        : this(typeof(BuiltInIcons).Assembly.GetManifestResourceStream(Resource)
            ?? throw new InvalidOperationException($"The assembly does not embed {Resource}."))
    {
    }

    internal BuiltInIcons(Stream archive)
    {
        _archive = new ZipArchive(archive, ZipArchiveMode.Read);
        _entries = _archive.Entries
            .Where(e => e.Length > 0 && e.FullName.EndsWith(".svg", StringComparison.Ordinal) && IconDirectory.ContentTypeOf(e.FullName) is not null)
            .ToFrozenDictionary(e => e.FullName, StringComparer.Ordinal);
        Names = _entries.Keys.Order(StringComparer.Ordinal).ToList();
        // A key two logos share, such as those of "a-b" and "ab", names neither.
        _byKey = Names.GroupBy(n => Key(n[..^4]), StringComparer.Ordinal)
            .Where(g => g.Key.Length > 0 && g.Count() == 1)
            .ToFrozenDictionary(g => g.Key, g => g.Single(), StringComparer.Ordinal);
    }

    /// <summary>The file names, sorted: the logo's name and <c>.svg</c>.</summary>
    public IReadOnlyList<string> Names { get; }

    public bool Has(string name) => _entries.ContainsKey(name);

    /// <summary>The logo's bytes; null when there is no such logo.</summary>
    public byte[]? Read(string name) => _entries.TryGetValue(name, out var entry) ? ReadEntry(entry) : null;

    /// <summary>Where the set comes from, its licence and what was changed, as the archive states it.</summary>
    public string Notice() => _archive.GetEntry("NOTICE") is { } entry ? Encoding.UTF8.GetString(ReadEntry(entry)) : "";

    /// <summary>The licence text the archive carries.</summary>
    public string Licence() => _archive.GetEntry("LICENSE") is { } entry ? Encoding.UTF8.GetString(ReadEntry(entry)) : "";

    /// <summary>
    /// The logo for a service of this name: the one named exactly so, else the only one whose name has the same letters and
    /// digits, so <c>pihole</c> finds <c>pi-hole</c>. Null when there is none.
    /// </summary>
    public string? Match(string serviceName)
    {
        var exact = serviceName.ToLowerInvariant() + ".svg";
        if (_entries.ContainsKey(exact))
            return exact;
        return Key(serviceName) is { Length: > 0 } key ? _byKey.GetValueOrDefault(key) : null;
    }

    public void Dispose() => _archive.Dispose();

    private static string Key(string name) => string.Concat(name.Where(char.IsAsciiLetterOrDigit)).ToLowerInvariant();

    private byte[] ReadEntry(ZipArchiveEntry entry)
    {
        lock (_lock)
        {
            using var content = entry.Open();
            var bytes = new byte[entry.Length];
            content.ReadExactly(bytes);
            return bytes;
        }
    }
}

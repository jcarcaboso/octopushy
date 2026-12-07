using Octopushy.Server.Icons;

namespace Octopushy.Tests.Server;

/// <summary>The built-in service logos as the server ships them; scripts/builtin-icons.sh builds the archive. See docs/service-icons.md.</summary>
public class BuiltInIconsTests
{
    [Fact]
    public void Every_logo_is_a_plain_svg_under_a_name_the_icons_directory_would_take()
    {
        using var icons = new BuiltInIcons();
        Assert.True(icons.Names.Count > 2000, $"{icons.Names.Count} logos");
        Assert.Equal(icons.Names.Order(StringComparer.Ordinal), icons.Names);
        foreach (var name in icons.Names)
        {
            Assert.Equal("image/svg+xml", IconDirectory.ContentTypeOf(name));
            Assert.Equal(name, name.ToLowerInvariant());
            var bytes = icons.Read(name)!;
            // What an uploaded picture must pass, and no larger than one.
            Assert.True(bytes.Length is > 0 and <= IconEndpoints.MaxPictureBytes, name);
            Assert.True(IconEndpoints.Matches("image/svg+xml", bytes), name);
        }
        Assert.Null(icons.Read("LICENSE"));
        Assert.Null(icons.Read("NOTICE"));
        Assert.Null(icons.Read("no-such-logo.svg"));
        Assert.False(icons.Has("NOTICE"));
    }

    [Fact]
    public void The_archive_says_where_the_logos_come_from_and_carries_their_licence()
    {
        using var icons = new BuiltInIcons();
        var notice = icons.Notice();
        Assert.Contains("https://github.com/selfhst/icons", notice);
        Assert.Matches("Commit:   [0-9a-f]{40} ", notice);
        Assert.Contains("CC BY 4.0", notice);
        Assert.Contains($"{icons.Names.Count} files", notice);
        Assert.StartsWith("Attribution 4.0 International", icons.Licence());
    }

    [Theory]
    [InlineData("grafana", "grafana.svg")]
    [InlineData("Grafana", "grafana.svg")]
    [InlineData("pi-hole", "pi-hole.svg")]
    [InlineData("pihole", "pi-hole.svg")]
    [InlineData("home_assistant", "home-assistant.svg")]
    [InlineData("uptimekuma", "uptime-kuma.svg")]
    [InlineData("web", null)]
    [InlineData("grafana-internal", null)]
    [InlineData("--", null)]
    [InlineData("", null)]
    public void A_logo_is_found_by_the_services_name_or_by_its_letters_and_digits(string service, string? logo)
    {
        using var icons = new BuiltInIcons();
        Assert.Equal(logo, icons.Match(service));
    }

    [Fact]
    public void A_key_two_logos_share_names_neither_of_them()
    {
        using var archive = new MemoryStream();
        using (var zip = new System.IO.Compression.ZipArchive(archive, System.IO.Compression.ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var name in new[] { "a-b.svg", "ab.svg", "c-d.svg", "NOTICE", "e.png", ".f.svg" })
            {
                using var entry = zip.CreateEntry(name).Open();
                entry.Write("<svg xmlns=\"http://www.w3.org/2000/svg\"/>"u8);
            }
        }
        archive.Position = 0;
        using var icons = new BuiltInIcons(archive);
        Assert.Equal(["a-b.svg", "ab.svg", "c-d.svg"], icons.Names);
        Assert.Equal("ab.svg", icons.Match("ab"));
        Assert.Equal("a-b.svg", icons.Match("a-b"));
        Assert.Null(icons.Match("a_b"));
        Assert.Equal("c-d.svg", icons.Match("cd"));
    }
}

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Octopushy.Server.Api;
using Octopushy.Server.Data;

namespace Octopushy.Server.Orchestration;

/// <summary>
/// Parses, bounds, and persists the structured disk report a guest's configure run hands back via <c>octopushy_disk</c>.
/// Tool output is treated as hostile input: every field is type-checked, range-checked, and length-bounded before storage.
/// </summary>
public static class GuestDiskReport
{
    private const int MaxCategories = 16;
    private const int MaxReasons = 16;
    private const int MaxItems = 25;
    private const int MaxDeletedOpen = 10;
    private const int MaxShort = 64;
    private const int MaxText = 256;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Records <c>outputs["disk"]</c> on <paramref name="configuration"/> when it is a valid disk report.
    /// Invalid or malformed payloads leave any previous report untouched.
    /// </summary>
    public static bool Record(GuestConfiguration configuration, Run run, string action, JsonNode? outputs, DateTimeOffset now)
    {
        if (outputs?["disk"] is not JsonObject disk)
            return false;

        var parsed = Parse(disk, run.Id, run.Number, action, now);
        if (parsed is null)
            return false;

        configuration.DiskReport = JsonSerializer.Serialize(parsed, Json);
        return true;
    }

    /// <summary>Reads a persisted disk report from <see cref="GuestConfiguration.DiskReport"/>.</summary>
    public static GuestDiskReportDto? Read(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return null;
        try
        {
            return JsonSerializer.Deserialize<GuestDiskReportDto>(json, Json);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    internal static GuestDiskReportDto? Parse(JsonObject disk, Guid runId, long runNumber, string action, DateTimeOffset reportedAt)
    {
        if (disk["filesystem"] is not JsonObject fsObj)
            return null;
        var size = NonNegativeLong(fsObj["size"]);
        var free = NonNegativeLong(fsObj["free"]);
        if (size is not > 0 || free is null || free > size)
            return null;

        var fs = new GuestDiskFilesystemDto(
            CleanText(fsObj["path"], MaxShort) ?? "/",
            CleanText(fsObj["type"], MaxShort) ?? "unknown",
            size.Value,
            free.Value);

        var categories = new List<GuestDiskCategoryDto>();
        if (disk["totals"] is JsonObject totalsObj)
        {
            foreach (var (key, node) in totalsObj)
            {
                if (categories.Count >= MaxCategories)
                    break;
                var name = CleanText(key, MaxShort);
                if (name is null || node is not JsonObject cat)
                    continue;
                var eligible = NonNegativeLong(cat["eligible"]) ?? 0;
                var kept = NonNegativeLong(cat["kept"]) ?? 0;
                categories.Add(new GuestDiskCategoryDto(name, eligible, kept));
            }
        }

        var keptByReason = new List<GuestDiskReasonDto>();
        if (disk["kept_by_reason"] is JsonObject reasonsObj)
        {
            foreach (var (key, node) in reasonsObj)
            {
                if (keptByReason.Count >= MaxReasons)
                    break;
                var name = CleanText(key, MaxShort);
                var bytes = NonNegativeLong(node);
                if (name is null || bytes is null)
                    continue;
                keptByReason.Add(new GuestDiskReasonDto(name, bytes.Value));
            }
        }

        keptByReason.Sort((a, b) => b.Bytes.CompareTo(a.Bytes));

        var reclaimableBytes = categories.Sum(c => c.EligibleBytes);
        var keptBytes = categories.Sum(c => c.KeptBytes);
        if (keptBytes == 0 && keptByReason.Count > 0)
            keptBytes = keptByReason.Sum(r => r.Bytes);

        GuestDiskT3Dto? t3 = null;
        if (disk["t3"] is JsonObject t3Obj && CleanText(t3Obj["state"], MaxShort) is { } t3State)
        {
            var threads = NonNegativeLong(t3Obj["threads"]);
            t3 = new GuestDiskT3Dto(
                t3State,
                threads is <= int.MaxValue ? (int)threads.Value : null,
                CleanText(t3Obj["reason"], MaxText));
        }

        var largestEligible = ReadItems(disk["largest_eligible"], MaxItems, splitReason: false);
        var largestKept = ReadItems(disk["largest_kept"], MaxItems, splitReason: true);
        var deletedOpen = ReadItems(disk["deleted_open"], MaxDeletedOpen, splitReason: false);

        return new GuestDiskReportDto(
            runId,
            runNumber,
            CleanText(action, MaxShort) ?? "disk-report",
            reportedAt,
            fs,
            reclaimableBytes,
            keptBytes,
            categories,
            keptByReason,
            largestEligible,
            largestKept,
            deletedOpen,
            t3);
    }

    private static List<GuestDiskItemDto> ReadItems(JsonNode? node, int limit, bool splitReason)
    {
        var list = new List<GuestDiskItemDto>();
        if (node is not JsonArray array)
            return list;

        foreach (var entry in array)
        {
            if (list.Count >= limit)
                break;

            if (entry is JsonObject obj && CleanText(obj["path"], MaxText) is { } path)
            {
                var sizeText = CleanText(obj["sizeText"], MaxShort)
                    ?? (NonNegativeLong(obj["bytes"]) is { } b ? FormatGiB(b) : null);
                var detail = CleanText(obj["reason"] ?? obj["category"] ?? obj["detail"], MaxText);
                list.Add(new GuestDiskItemDto(path, sizeText, detail));
                continue;
            }

            if (CleanText(entry, MaxText) is { } line)
                list.Add(ParseLineItem(line, splitReason));
        }

        return list;
    }

    /// <summary>
    /// Parses a <c>machine-disk.py</c> line such as <c>"0.3 GiB podman unused images"</c> or
    /// <c>"48.6 GiB /path/target: a T3 thread was active 4h ago"</c> into structured display fields.
    /// </summary>
    private static GuestDiskItemDto ParseLineItem(string line, bool splitReason)
    {
        string? sizeText = null;
        var rest = line;

        var gibIdx = line.IndexOf(" GiB ", StringComparison.Ordinal);
        if (gibIdx > 0 && gibIdx <= 12
            && double.TryParse(line[..gibIdx], NumberStyles.Float, CultureInfo.InvariantCulture, out _))
        {
            sizeText = line[..(gibIdx + 4)];
            rest = line[(gibIdx + 5)..].Trim();
        }

        if (splitReason)
        {
            var colon = rest.IndexOf(": ", StringComparison.Ordinal);
            if (colon > 0)
            {
                return new GuestDiskItemDto(rest[..colon].Trim(), sizeText, rest[(colon + 2)..].Trim());
            }
        }

        return new GuestDiskItemDto(rest, sizeText, null);
    }

    private static string FormatGiB(long bytes) =>
        string.Format(CultureInfo.InvariantCulture, "{0:0.0} GiB", bytes / (1024d * 1024 * 1024));

    private static long? NonNegativeLong(JsonNode? node)
    {
        if (node is not JsonValue value)
            return null;
        if (value.TryGetValue<long>(out var l))
            return l >= 0 ? l : null;
        if (value.TryGetValue<double>(out var d) && double.IsFinite(d) && d >= 0 && d <= long.MaxValue)
            return (long)d;
        return null;
    }

    private static string? CleanText(JsonNode? node, int maxLength) =>
        node is JsonValue v && v.TryGetValue<string>(out var text) ? CleanText(text, maxLength) : null;

    private static string? CleanText(string? raw, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        var cleaned = new string(raw.Trim().Where(c => !char.IsControl(c)).Take(maxLength).ToArray()).Trim();
        return cleaned.Length == 0 ? null : cleaned;
    }
}

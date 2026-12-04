using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.RegularExpressions;
using Amazon.Runtime;
using Amazon.S3;
using Amazon.S3.Model;
using Octopushy.Server.Data;

namespace Octopushy.Server.Backups;

/// <summary>
/// Where in an S3-compatible object store scheduled backups go, as the schedule holds it. The secret key is not here: it is
/// the store's <see cref="ScheduledBackups.S3SecretKeyKey"/>.
/// </summary>
/// <param name="Endpoint">The endpoint's URL, <c>scheme://host[:port]</c>, with no path.</param>
/// <param name="Prefix">What every key starts with: empty, or ending in <c>/</c> and never starting with one.</param>
/// <param name="CertificateSha256">The SHA-256 of the endpoint's certificate, 64 lowercase hex digits, or null to check its chain.</param>
/// <param name="DeleteOld">Whether the server deletes its own oldest backups beyond those kept, or leaves that to the bucket.</param>
public sealed record BackupS3Settings(
    string Endpoint,
    string Region,
    string Bucket,
    string Prefix,
    bool PathStyle,
    string AccessKeyId,
    string? CertificateSha256,
    bool DeleteOld)
{
    /// <summary>The schedule's S3 settings, or null when they are not all set.</summary>
    public static BackupS3Settings? From(BackupSchedule s) =>
        s is { S3Endpoint: { } endpoint, S3Bucket: { } bucket, S3AccessKeyId: { } accessKeyId }
            ? new(endpoint, s.S3Region, bucket, s.S3Prefix, s.S3PathStyle, accessKeyId, s.S3CertificateSha256, s.S3DeleteOld)
            : null;

    /// <summary>What the API and notifications show for it.</summary>
    public string Location => $"s3://{Bucket}/{Prefix}";

    /// <summary>The endpoint's host and port, as details name it.</summary>
    public string Host => new Uri(Endpoint).Authority;

    /// <summary>Whether the endpoint is plain HTTP, so the keys' signatures and the encrypted backups cross the network without TLS.</summary>
    public bool Insecure => Endpoint.StartsWith("http:", StringComparison.Ordinal);
}

/// <summary>Checks and normalises the S3 settings an operator gives. Each method returns why a value cannot be used, or null.</summary>
public static partial class BackupS3Rules
{
    public const string DefaultRegion = "us-east-1";
    public const int MaxEndpointLength = 255;
    public const int MaxRegionLength = 64;
    public const int MaxBucketLength = 63;
    public const int MaxPrefixLength = 512;
    public const int MaxAccessKeyIdLength = 128;
    public const int MaxSecretKeyLength = 256;

    /// <summary>An absolute <c>http</c> or <c>https</c> URL with a host and nothing after it; normalised to <c>scheme://host[:port]</c>.</summary>
    public static string? Endpoint(string? value, out string normalised)
    {
        normalised = "";
        var text = value?.Trim() ?? "";
        if (text.Length == 0)
            return "Give the S3 endpoint, such as https://s3.example.com or http://nas.home.arpa:9000.";
        if (text.Length > MaxEndpointLength)
            return $"Write the endpoint in at most {MaxEndpointLength} characters.";
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https") || string.IsNullOrEmpty(uri.Host))
            return "The endpoint must be an http or https URL, such as https://s3.example.com.";
        if (uri.UserInfo.Length > 0)
            return "Leave credentials out of the endpoint: give the access key and secret key on their own.";
        if (uri.AbsolutePath != "/" || uri.Query.Length > 0 || uri.Fragment.Length > 0)
            return "Give the endpoint without a path or query; the bucket and prefix are set on their own.";
        normalised = uri.GetLeftPart(UriPartial.Authority);
        return null;
    }

    public static string? Region(string? value, out string normalised)
    {
        normalised = string.IsNullOrWhiteSpace(value) ? DefaultRegion : value.Trim();
        return RegionPattern().IsMatch(normalised) ? null : "That is not a region; use the name the store gives, such as us-east-1.";
    }

    /// <summary>S3's naming rules for a general purpose bucket.</summary>
    public static string? Bucket(string? value, out string normalised)
    {
        var name = normalised = value?.Trim() ?? "";
        if (name.Length == 0)
            return "Give the bucket's name.";
        if (!BucketPattern().IsMatch(name) || name.Contains("..") || IPAddress.TryParse(name, out _)
            || ReservedBucketPrefixes.Any(p => name.StartsWith(p, StringComparison.Ordinal))
            || ReservedBucketSuffixes.Any(s => name.EndsWith(s, StringComparison.Ordinal)))
            return "That is not a bucket name: use 3 to 63 lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit.";
        return null;
    }

    private static readonly string[] ReservedBucketPrefixes = ["xn--", "sthree-", "amzn-s3-demo-"];
    private static readonly string[] ReservedBucketSuffixes = ["-s3alias", "--ol-s3", ".mrap", "--x-s3", "--table-s3"];

    /// <summary>Segments of S3's safe characters, without <c>.</c> or <c>..</c>; normalised to no leading <c>/</c> and one trailing one, or empty.</summary>
    public static string? Prefix(string? value, out string normalised)
    {
        var text = (value?.Trim() ?? "").TrimStart('/');
        normalised = "";
        if (text.Length == 0)
            return null;
        if (!text.EndsWith('/'))
            text += "/";
        if (text.Length > MaxPrefixLength)
            return $"Write the prefix in at most {MaxPrefixLength} characters.";
        if (!PrefixPattern().IsMatch(text))
            return "Write the prefix with letters, digits and ! - _ . * ' ( ), in parts separated by /.";
        if (text.TrimEnd('/').Split('/').Any(segment => segment is "" or "." or ".."))
            return "The prefix may not have empty, . or .. parts.";
        normalised = text;
        return null;
    }

    public static string? AccessKeyId(string? value, out string normalised)
    {
        normalised = value?.Trim() ?? "";
        if (normalised.Length == 0)
            return "Give the access key ID.";
        return normalised.Length <= MaxAccessKeyIdLength && PrintablePattern().IsMatch(normalised)
            ? null
            : $"That is not an access key ID: use at most {MaxAccessKeyIdLength} printable characters without spaces.";
    }

    public static string? SecretKey(string value, out string normalised)
    {
        normalised = value.Trim();
        if (normalised.Length == 0)
            return "Give the secret key, or leave it out to keep the stored one.";
        return normalised.Length <= MaxSecretKeyLength && !normalised.Any(char.IsControl)
            ? null
            : $"That is not a secret key: use at most {MaxSecretKeyLength} characters on one line.";
    }

    /// <summary>64 hex digits, with or without colons or spaces between them; normalised to lowercase hex, or null when not given.</summary>
    public static string? CertificateSha256(string? value, out string? normalised)
    {
        normalised = null;
        var text = (value ?? "").Replace(":", "", StringComparison.Ordinal).Replace(" ", "", StringComparison.Ordinal).Trim();
        if (text.Length == 0)
            return null;
        if (!HexPattern().IsMatch(text))
            return "The certificate's SHA-256 is 64 hex digits, with or without colons between pairs.";
        normalised = text.ToLowerInvariant();
        return null;
    }

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]
    private static partial Regex RegionPattern();

    [GeneratedRegex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")]
    private static partial Regex BucketPattern();

    [GeneratedRegex(@"^[A-Za-z0-9!_.*'()/-]+$")]
    private static partial Regex PrefixPattern();

    [GeneratedRegex(@"^[\x21-\x7E]+$")]
    private static partial Regex PrintablePattern();

    [GeneratedRegex("^[0-9A-Fa-f]{64}$")]
    private static partial Regex HexPattern();
}

/// <summary>
/// Checks the endpoint's certificate: by its SHA-256 alone when a pin is set, so a NAS with a certificate it made itself can be
/// trusted, and by its chain and name otherwise. Remembers what it refused, for the failure's detail.
/// </summary>
internal sealed class S3CertificateCheck(string? pin)
{
    /// <summary>The SHA-256 of the last certificate refused, in lowercase hex.</summary>
    public string? Refused { get; private set; }

    /// <summary>Why the last certificate was refused when no pin is set: what the chain check found.</summary>
    public SslPolicyErrors RefusedErrors { get; private set; }

    public bool Pinned => pin is not null;

    public bool Validate(X509Certificate? certificate, SslPolicyErrors errors)
    {
        if (pin is not null)
        {
            if (Matches(certificate, pin))
                return true;
            Refused = certificate is null ? null : Fingerprint(certificate);
            return false;
        }

        if (errors == SslPolicyErrors.None)
            return true;
        (Refused, RefusedErrors) = (certificate is null ? null : Fingerprint(certificate), errors);
        return false;
    }

    public static string Fingerprint(X509Certificate certificate) => Convert.ToHexStringLower(SHA256.HashData(certificate.GetRawCertData()));

    /// <summary>Whether the certificate's SHA-256 is <paramref name="pin"/>, 64 lowercase hex digits, compared in fixed time.</summary>
    public static bool Matches(X509Certificate? certificate, string pin) =>
        certificate is not null && pin.Length == 64
        && CryptographicOperations.FixedTimeEquals(SHA256.HashData(certificate.GetRawCertData()), Convert.FromHexString(pin));
}

/// <summary>
/// The one HTTP client of an S3 client, with <see cref="S3CertificateCheck"/> in place of the default check. The SDK neither
/// caches nor disposes it; <see cref="S3Destination"/> disposes it with the client.
/// </summary>
internal sealed class S3HttpClientFactory(S3CertificateCheck check, TimeSpan timeout) : HttpClientFactory, IDisposable
{
    private readonly Lock _gate = new();
    private HttpClient? _client;

    public override HttpClient CreateHttpClient(IClientConfig clientConfig)
    {
        lock (_gate)
            return _client ??= new HttpClient(new SocketsHttpHandler
            {
                ConnectTimeout = TimeSpan.FromSeconds(15),
                AllowAutoRedirect = false,
                AutomaticDecompression = DecompressionMethods.None,
                SslOptions = new SslClientAuthenticationOptions
                {
                    RemoteCertificateValidationCallback = (_, certificate, _, errors) => check.Validate(certificate, errors),
                },
            })
            { Timeout = timeout };
    }

    public override bool UseSDKHttpClientCaching(IClientConfig clientConfig) => false;

    public override bool DisposeHttpClientsAfterUse(IClientConfig clientConfig) => false;

    public override string GetConfigUniqueString(IClientConfig clientConfig) => "octopushy-backups";

    public void Dispose()
    {
        lock (_gate)
            _client?.Dispose();
    }
}

/// <summary>
/// A bucket of an S3-compatible object store. A backup is sent from the staged file whole, or in parts when it is large, each
/// request with its <c>Content-MD5</c>, as a bucket with Object Lock requires. An object appears only once it is complete, so
/// there is no <c>.partial</c>. Retention lists and deletes only this installation's names, and only when the settings say so.
/// See docs/backups.md.
/// </summary>
internal sealed partial class S3Destination : IBackupDestination
{
    /// <summary>How long one request may take: a part of <see cref="DefaultPartSize"/> needs a little over 1 Mbit/s.</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(60);

    /// <summary>A backup up to this size is sent in one request; a larger one in parts of <see cref="DefaultPartSize"/>.</summary>
    public const long DefaultMultipartThreshold = 8L * 1024 * 1024;

    /// <summary>The size of each part but the last. S3 takes parts of at least 5 MiB and at most 10,000 of them.</summary>
    public const long DefaultPartSize = 8L * 1024 * 1024;

    /// <summary>The most objects a look lists under the prefix, a thousand at a time.</summary>
    private const int MaxListPages = 20;

    private readonly BackupS3Settings _settings;
    private readonly string? _secretKey;
    private readonly BackupNames _names;
    private readonly ILogger _logger;
    private readonly long _multipartThreshold;
    private readonly long _partSize;
    private readonly S3CertificateCheck _check;
    private readonly S3HttpClientFactory _http;
    private readonly AmazonS3Client? _client;

    public S3Destination(BackupS3Settings settings, string? secretKey, BackupNames names, ILogger logger,
        long multipartThreshold = DefaultMultipartThreshold, long partSize = DefaultPartSize)
    {
        (_settings, _secretKey, _names, _logger, _multipartThreshold, _partSize) = (settings, secretKey, names, logger, multipartThreshold, partSize);
        _check = new S3CertificateCheck(settings.CertificateSha256);
        _http = new S3HttpClientFactory(_check, RequestTimeout);
        if (secretKey is null)
            return;
        _client = new AmazonS3Client(new BasicAWSCredentials(settings.AccessKeyId, secretKey), new AmazonS3Config
        {
            ServiceURL = settings.Endpoint,
            AuthenticationRegion = settings.Region,
            ForcePathStyle = settings.PathStyle,
            Timeout = RequestTimeout,
            MaxErrorRetry = 2,
            // Recent SDKs add CRC checksums to every upload and check them on every download; several S3-compatible stores
            // refuse the headers. Content-MD5 is sent instead, on every upload request.
            RequestChecksumCalculation = RequestChecksumCalculation.WHEN_REQUIRED,
            ResponseChecksumValidation = ResponseChecksumValidation.WHEN_REQUIRED,
            HttpClientFactory = _http,
        });
    }

    public string Key => string.Join('\n', BackupDestinationKinds.S3, _settings.Endpoint, _settings.Region, _settings.Bucket, _settings.Prefix,
        _settings.PathStyle, _settings.AccessKeyId, _settings.CertificateSha256,
        _secretKey is null ? "" : Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(_secretKey))));

    public BackupDestinationDto Describe(string state, string? detail) =>
        new(BackupDestinationKinds.S3, _settings.Location, null, _settings.Endpoint, null, state, detail, null);

    public string Unanswered(TimeSpan timeout) => $"{_settings.Host} did not answer within {timeout.TotalSeconds:0} seconds.";

    private AmazonS3Client Client => _client ?? throw new BackupFailedException(BackupScheduleFailures.NoCredentials,
        "No S3 secret key is stored, as after restoring a backup without secrets. Enter it with the schedule.");

    public async Task<BackupDestinationReport> InspectAsync(DateTimeOffset now, CancellationToken ct)
    {
        BackupDestinationReport Report(string state, string? detail, IReadOnlyList<BackupFileDto>? files = null, int others = 0) =>
            new(Describe(state, detail), files ?? [], others);
        try
        {
            var objects = await ListAsync(MaxListPages, ct);
            var (own, ahead) = _names.Sort(objects, NameOf, now);
            var files = own.Select(o => new BackupFileDto(NameOf(o), o.Size ?? 0,
                o.LastModified is { } at ? new DateTimeOffset(DateTime.SpecifyKind(at.ToUniversalTime(), DateTimeKind.Utc)) : default)).ToList();
            var others = objects.Count(o => !_names.Owns(NameOf(o)));
            return Report(BackupDestinationStates.Available, ahead.Count > 0 ? BackupFiles.AheadDetail(ahead.Count, "objects") : null, files, others);
        }
        catch (BackupFailedException e)
        {
            return Report(e.Code == BackupScheduleFailures.BucketMissing ? BackupDestinationStates.Missing : BackupDestinationStates.Error, e.Message);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return Report(BackupDestinationStates.Error, Unanswered(ScheduledBackups.InspectAbandon));
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // What the exception says is not shown: it may quote the request. The log has it.
            _logger.LogWarning(e, "Looking at the backup bucket failed.");
            return Report(BackupDestinationStates.Error, $"Looking at {_settings.Location} failed ({e.GetType().Name}). The server's log has the details.");
        }
    }

    public async Task CheckAsync(CancellationToken ct) => await ListAsync(0, ct);

    /// <summary>
    /// The backups directly under the prefix, at most <paramref name="pages"/> thousand; with none, only asks for one key, to
    /// find out whether the bucket answers to these credentials.
    /// </summary>
    private async Task<List<S3Object>> ListAsync(int pages, CancellationToken ct)
    {
        var objects = new List<S3Object>();
        var request = new ListObjectsV2Request { BucketName = _settings.Bucket, Prefix = _settings.Prefix, Delimiter = "/", MaxKeys = pages == 0 ? 1 : 1000 };
        try
        {
            for (var page = 0; ; page++)
            {
                var response = await Client.ListObjectsV2Async(request, ct);
                objects.AddRange((response.S3Objects ?? []).Where(o => o.Key is { } key && key.Length > _settings.Prefix.Length && BackupNames.IsBackup(NameOf(o))));
                if (response.IsTruncated != true || page + 1 >= pages)
                    return objects;
                request.ContinuationToken = response.NextContinuationToken;
            }
        }
        catch (Exception e) when (Classify(e, ct) is { } failed)
        {
            throw failed;
        }
    }

    private string NameOf(S3Object o) => o.Key[_settings.Prefix.Length..];

    private string KeyOf(string name) => _settings.Prefix + name;

    public async Task WriteAsync(string staged, string name, CancellationToken ct)
    {
        var client = Client;
        var size = new FileInfo(staged).Length;
        try
        {
            if (size <= _multipartThreshold)
            {
                await client.PutObjectAsync(new PutObjectRequest
                {
                    BucketName = _settings.Bucket,
                    Key = KeyOf(name),
                    FilePath = staged,
                    ContentType = "application/octet-stream",
                    MD5Digest = await Md5Async(staged, 0, size, ct),
                    UseChunkEncoding = false,
                }, ct);
                return;
            }

            await WritePartsAsync(client, staged, KeyOf(name), size, ct);
        }
        catch (Exception e) when (Classify(e, ct) is { } failed)
        {
            throw failed;
        }
    }

    /// <summary>Sends the file in parts. Any failure aborts the upload, so its parts do not stay in the bucket.</summary>
    private async Task WritePartsAsync(AmazonS3Client client, string staged, string key, long size, CancellationToken ct)
    {
        var upload = await client.InitiateMultipartUploadAsync(new InitiateMultipartUploadRequest
        {
            BucketName = _settings.Bucket,
            Key = key,
            ContentType = "application/octet-stream",
        }, ct);
        try
        {
            var parts = new List<PartETag>();
            for (var (position, number) = (0L, 1); position < size; position += _partSize, number++)
            {
                var length = Math.Min(_partSize, size - position);
                var part = await client.UploadPartAsync(new UploadPartRequest
                {
                    BucketName = _settings.Bucket,
                    Key = key,
                    UploadId = upload.UploadId,
                    PartNumber = number,
                    FilePath = staged,
                    FilePosition = position,
                    PartSize = length,
                    IsLastPart = position + length >= size,
                    MD5Digest = await Md5Async(staged, position, length, ct),
                    UseChunkEncoding = false,
                }, ct);
                parts.Add(new PartETag(number, part.ETag));
            }

            await client.CompleteMultipartUploadAsync(new CompleteMultipartUploadRequest
            {
                BucketName = _settings.Bucket,
                Key = key,
                UploadId = upload.UploadId,
                PartETags = parts,
            }, ct);
        }
        catch
        {
            try
            {
                using var abort = new CancellationTokenSource(RequestTimeout);
                await client.AbortMultipartUploadAsync(new AbortMultipartUploadRequest { BucketName = _settings.Bucket, Key = key, UploadId = upload.UploadId },
                    abort.Token);
            }
            catch (Exception e)
            {
                _logger.LogWarning("The multipart upload of {Key} could not be aborted ({Error}); its parts stay until the bucket's lifecycle removes them.",
                    key, ErrorName(e));
            }

            throw;
        }
    }

    /// <summary>The base64 MD5 of a range of the file: what <c>Content-MD5</c> carries.</summary>
    private static async Task<string> Md5Async(string path, long position, long length, CancellationToken ct)
    {
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16, useAsync: true);
        file.Position = position;
        using var md5 = IncrementalHash.CreateHash(HashAlgorithmName.MD5);
        var buffer = new byte[1 << 16];
        for (var left = length; left > 0;)
        {
            var read = await file.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, left)), ct);
            if (read == 0)
                throw new IOException($"{path} ended before the part it was read for.");
            md5.AppendData(buffer, 0, read);
            left -= read;
        }

        return Convert.ToBase64String(md5.GetHashAndReset());
    }

    public async Task<string?> PruneAsync(int keep, string written, DateTimeOffset now, CancellationToken ct)
    {
        if (!_settings.DeleteOld)
            return null;
        List<S3Object> objects;
        try
        {
            objects = await ListAsync(MaxListPages, ct);
        }
        catch (BackupFailedException e)
        {
            _logger.LogWarning("The bucket could not be listed to delete old backups ({Code}): {Detail}", e.Code, e.Message);
            return $"The bucket could not be listed to delete old backups: {e.Message}";
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            // The backup is written: nothing here may fail it. What the exception says is not shown: it may quote the request.
            _logger.LogWarning(e, "The bucket could not be listed to delete old backups.");
            return $"The bucket could not be listed to delete old backups ({e.GetType().Name}). The server's log has the details.";
        }

        var (own, ahead) = _names.Sort(objects, NameOf, now);
        if (ahead.Count > 0)
            _logger.LogWarning("{Count} objects in the bucket carry this installation's id with a time ahead of the clock; they are neither counted nor deleted: {Objects}",
                ahead.Count, string.Join(", ", ahead.Select(o => o.Key)));
        var refused = new List<(string Name, string Why)>();
        foreach (var old in BackupNames.Expired(own, NameOf, written, keep))
        {
            try
            {
                await Client.DeleteObjectAsync(new DeleteObjectRequest { BucketName = _settings.Bucket, Key = old.Key }, ct);
            }
            catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                _logger.LogWarning("{Key} could not be deleted from the bucket: {Error}", old.Key, ErrorName(e));
                refused.Add((NameOf(old), ErrorName(e)));
            }
        }

        if (refused.Count == 0)
            return null;
        var why = string.Join(", ", refused.Select(r => r.Why).Distinct());
        return $"{refused.Count} old backups could not be deleted ({why}), as without permission to delete: "
            + $"{string.Join(", ", refused.Select(r => r.Name))}. Let the bucket's lifecycle delete them, or turn off deleting old backups.";
    }

    /// <summary>
    /// The failure an S3 error is, with a detail of the server's own words: never the store's message, a signature, a request
    /// or the keys. Null for cancellation by <paramref name="ct"/>, and for errors that are not the store's or the network's.
    /// </summary>
    private BackupFailedException? Classify(Exception e, CancellationToken ct)
    {
        if (e is BackupFailedException failed)
            return failed;
        if (ct.IsCancellationRequested && e is OperationCanceledException)
            return null;
        var host = _settings.Host;
        if (e is AmazonS3Exception s3)
        {
            var code = ErrorName(s3);
            if (s3.ErrorCode == "NoSuchBucket")
                return new(BackupScheduleFailures.BucketMissing, $"The bucket {_settings.Bucket} does not exist at {host}.", e);
            if (s3.ErrorCode is "InvalidAccessKeyId" or "SignatureDoesNotMatch" or "AccessDenied" or "InvalidToken" or "ExpiredToken"
                or "AllAccessDisabled" or "AuthorizationHeaderMalformed" || s3.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized)
                return new(BackupScheduleFailures.AuthFailed, s3.ErrorCode switch
                {
                    "InvalidAccessKeyId" => $"{host} does not know the access key ({code}).",
                    "SignatureDoesNotMatch" => $"{host} refused the request's signature: the secret key does not match the access key ({code}).",
                    "AccessDenied" => $"{host} refused the request ({code}): the access key may not do it in {_settings.Location}. Check the bucket policy.",
                    "AuthorizationHeaderMalformed" => $"{host} refused the request's signature ({code}). Check the region.",
                    _ => $"{host} refused the credentials ({code}).",
                }, e);
            return new(BackupScheduleFailures.UploadFailed, $"{host} answered {code}.", e);
        }

        if (Find<SocketException>(e) is { } socket)
            return socket.SocketErrorCode switch
            {
                SocketError.HostNotFound or SocketError.TryAgain or SocketError.NoData =>
                    new(BackupScheduleFailures.Unreachable, $"The endpoint's host name does not resolve: {_settings.Host}.", e),
                SocketError.ConnectionRefused => new(BackupScheduleFailures.Unreachable, $"Nothing answers at {host}: the connection was refused.", e),
                SocketError.TimedOut => new(BackupScheduleFailures.NotResponding, $"{host} did not answer: the connection timed out.", e),
                SocketError.NetworkUnreachable or SocketError.HostUnreachable or SocketError.NetworkDown or SocketError.HostDown =>
                    new(BackupScheduleFailures.Unreachable, $"{host} cannot be reached from the server ({socket.SocketErrorCode}).", e),
                _ => new(BackupScheduleFailures.UploadFailed, $"The connection to {host} failed ({socket.SocketErrorCode}).", e),
            };

        if (Find<AuthenticationException>(e) is not null || Find<HttpRequestException>(e) is { HttpRequestError: HttpRequestError.SecureConnectionError })
            return new(BackupScheduleFailures.Unreachable, (_check.Pinned, _check.Refused) switch
            {
                (true, { } seen) => $"TLS to {host} failed: its certificate has the SHA-256 {seen}, not the pinned one.",
                (false, { } seen) => $"TLS to {host} failed: its certificate is not trusted ({_check.RefusedErrors}). "
                    + $"If it is the store's own, pin its SHA-256: {seen}.",
                _ => $"TLS to {host} failed: the handshake did not complete. Is the endpoint https?",
            }, e);

        if (Find<HttpRequestException>(e) is { } http)
            return http.HttpRequestError switch
            {
                HttpRequestError.NameResolutionError => new(BackupScheduleFailures.Unreachable, $"The endpoint's host name does not resolve: {host}.", e),
                HttpRequestError.ConnectionError => new(BackupScheduleFailures.Unreachable, $"The server could not connect to {host}.", e),
                _ => new(BackupScheduleFailures.UploadFailed, $"The connection to {host} broke ({http.HttpRequestError}).", e),
            };

        if (Find<TimeoutException>(e) is not null || e is OperationCanceledException)
            return new(BackupScheduleFailures.NotResponding, Unanswered(RequestTimeout), e);

        if (e is AmazonServiceException service)
            return new(BackupScheduleFailures.UploadFailed, $"{host} answered {ErrorName(service)}.", e);
        if (e is AmazonClientException)
            return new(BackupScheduleFailures.UploadFailed, $"The request to {host} failed ({e.GetType().Name}).", e);
        return null;
    }

    private static T? Find<T>(Exception? e) where T : Exception
    {
        for (; e is not null; e = e.InnerException)
            if (e is T found)
                return found;
        return null;
    }

    /// <summary>An error's code and status as safe text, or its type: never what the store wrote in it.</summary>
    private static string ErrorName(Exception e) => e switch
    {
        AmazonServiceException { ErrorCode: { Length: > 0 } code } service when SafeCode().IsMatch(code) =>
            service.StatusCode == 0 ? code : $"{code}, HTTP {(int)service.StatusCode}",
        AmazonServiceException { StatusCode: not 0 } service => $"HTTP {(int)service.StatusCode}",
        _ => e.GetType().Name,
    };

    [GeneratedRegex("^[A-Za-z0-9.-]{1,64}$")]
    private static partial Regex SafeCode();

    public void Dispose()
    {
        _client?.Dispose();
        _http.Dispose();
    }
}

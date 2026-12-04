using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Octopushy.Server.Backups;

/// <summary>Why a backup could not be read or restored. Each is a constant the API returns, never read out of a message.</summary>
public static class BackupFailures
{
    /// <summary>The file does not start like a backup.</summary>
    public const string NotABackup = "not-a-backup";

    /// <summary>The plaintext header does not match its own checksum: the file was damaged at its start.</summary>
    public const string DamagedHeader = "damaged-header";

    /// <summary>A later release wrote it, in a format this one does not know.</summary>
    public const string NewerFormat = "newer-format";

    public const string WrongPassphrase = "wrong-passphrase";

    /// <summary>It ends before its last encrypted part.</summary>
    public const string Truncated = "truncated";

    /// <summary>A part does not authenticate, or what it holds does not match the manifest.</summary>
    public const string Corrupt = "corrupt";

    /// <summary>The installation has data of its own, so a restore would mix two installations.</summary>
    public const string NotEmpty = "not-empty";

    /// <summary>The problem type the API answers with: <c>urn:octopushy:backup:</c> and the failure.</summary>
    public static string Type(string failure) => $"urn:octopushy:backup:{failure}";
}

public sealed class BackupException(string failure, string message, Exception? inner = null) : Exception(message, inner)
{
    /// <summary>One of <see cref="BackupFailures"/>.</summary>
    public string Failure { get; } = failure;
}

/// <summary>
/// The outer layer of a backup file: a small plaintext header, then the content in encrypted parts. See docs/backups.md.
/// <para>
/// Header: the magic bytes, a 4-byte big-endian length, that many bytes of JSON (<see cref="BackupHeader"/>), and the
/// SHA-256 of all three, which catches a damaged header before any key is derived. The key comes from the passphrase with
/// PBKDF2-HMAC-SHA256 and the header's salt: its first 32 bytes encrypt, its last 32 make the header's <c>check</c>, which
/// tells a wrong passphrase apart from a damaged part.
/// </para>
/// <para>
/// Parts: each is a flag byte (1 on the last part, 0 on every other), a 4-byte big-endian length, and that many bytes of
/// AES-256-GCM ciphertext and tag. The nonce is the part's number, 11 bytes big-endian, followed by the flag byte, and the
/// associated data is the header's SHA-256. So a part moved, dropped, repeated, cut short or taken from another file fails
/// to authenticate, a file that stops before its last part is known to be cut short, and a changed header fails every part.
/// </para>
/// </summary>
public static class BackupCipher
{
    /// <summary>The format this release writes, and the newest it reads.</summary>
    public const int FormatVersion = 1;

    public const string Extension = ".opyb";

    public const int MinimumPassphraseLength = 12;

    public const string Kdf = "pbkdf2-hmac-sha256";

    public const int Iterations = 600_000;

    /// <summary>Above this a header is refused rather than spending minutes on it.</summary>
    public const int MaxIterations = 10_000_000;

    public const int ChunkSize = 64 * 1024;

    private const int TagSize = 16;
    private const int NonceSize = 12;
    private const int MaxHeaderJson = 64 * 1024;

    private static ReadOnlySpan<byte> Magic => "OPYB\r\n\x1a\n"u8;

    private static ReadOnlySpan<byte> CheckLabel => "octopushy backup passphrase check"u8;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Writes the header and returns the stream to write the content to. The content is complete once <see cref="EncryptingStream.FinishAsync"/> ran.</summary>
    public static async Task<EncryptingStream> StartAsync(Stream output, string passphrase, CancellationToken ct)
    {
        if (passphrase.Length < MinimumPassphraseLength)
            throw new ArgumentException($"Use a passphrase of at least {MinimumPassphraseLength} characters.", nameof(passphrase));
        var salt = RandomNumberGenerator.GetBytes(16);
        var (key, check) = Derive(passphrase, salt, Iterations);
        var header = new BackupHeader(FormatVersion, new BackupKdf(Kdf, Iterations, salt), "aes-256-gcm", ChunkSize, check);
        var json = JsonSerializer.SerializeToUtf8Bytes(header, Json);
        var bytes = new byte[Magic.Length + 4 + json.Length + SHA256.HashSizeInBytes];
        Magic.CopyTo(bytes);
        BinaryPrimitives.WriteInt32BigEndian(bytes.AsSpan(Magic.Length), json.Length);
        json.CopyTo(bytes, Magic.Length + 4);
        var digest = SHA256.HashData(bytes.AsSpan(0, Magic.Length + 4 + json.Length));
        digest.CopyTo(bytes, Magic.Length + 4 + json.Length);
        await output.WriteAsync(bytes, ct);
        return new EncryptingStream(output, key, digest, ChunkSize);
    }

    /// <summary>Reads the header and checks the passphrase; the stream returned reads the content and authenticates each part.</summary>
    public static async Task<DecryptingStream> OpenAsync(Stream input, string passphrase, CancellationToken ct)
    {
        var prefix = new byte[Magic.Length + 4];
        if (await ReadFullyAsync(input, prefix, ct) < prefix.Length || !prefix.AsSpan(0, Magic.Length).SequenceEqual(Magic))
            throw new BackupException(BackupFailures.NotABackup, "This is not an Octopushy backup.");
        var length = BinaryPrimitives.ReadInt32BigEndian(prefix.AsSpan(Magic.Length));
        if (length is <= 0 or > MaxHeaderJson)
            throw new BackupException(BackupFailures.DamagedHeader, "The backup's header is damaged.");
        var rest = new byte[length + SHA256.HashSizeInBytes];
        if (await ReadFullyAsync(input, rest, ct) < rest.Length)
            throw new BackupException(BackupFailures.Truncated, "The backup is cut short: it ends inside its header.");
        var digest = SHA256.HashData([.. prefix, .. rest.AsSpan(0, length)]);
        if (!CryptographicOperations.FixedTimeEquals(digest, rest.AsSpan(length)))
            throw new BackupException(BackupFailures.DamagedHeader, "The backup's header is damaged.");

        BackupHeader? header;
        try
        {
            header = JsonSerializer.Deserialize<BackupHeader>(rest.AsSpan(0, length), Json);
        }
        catch (JsonException e)
        {
            throw new BackupException(BackupFailures.DamagedHeader, "The backup's header is damaged.", e);
        }

        if (header is null || header.FormatVersion < 1)
            throw new BackupException(BackupFailures.DamagedHeader, "The backup's header is damaged.");
        if (header.FormatVersion > FormatVersion)
            throw new BackupException(BackupFailures.NewerFormat,
                $"This backup is in format {header.FormatVersion}, from a later release of Octopushy; this release reads format {FormatVersion} and older. Restore it with that release or a later one.");
        if (header.Kdf is not { Name: Kdf, Salt.Length: >= 16 } kdf || kdf.Iterations is < Iterations or > MaxIterations
            || header.Cipher != "aes-256-gcm" || header.ChunkSize is < 1024 or > 1024 * 1024 || header.Check is not { Length: 32 })
            throw new BackupException(BackupFailures.DamagedHeader, "The backup's header names a key derivation or cipher this release does not use.");

        var (key, check) = Derive(passphrase, kdf.Salt, kdf.Iterations);
        if (!CryptographicOperations.FixedTimeEquals(check, header.Check))
        {
            CryptographicOperations.ZeroMemory(key);
            throw new BackupException(BackupFailures.WrongPassphrase, "The passphrase does not open this backup.");
        }

        return new DecryptingStream(input, key, digest, header.ChunkSize, header.FormatVersion);
    }

    private static (byte[] Key, byte[] Check) Derive(string passphrase, byte[] salt, int iterations)
    {
        // The same passphrase typed on another system may come in another Unicode form.
        var password = Encoding.UTF8.GetBytes(passphrase.Normalize(NormalizationForm.FormC));
        var derived = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, 64);
        try
        {
            return (derived[..32], HMACSHA256.HashData(derived.AsSpan(32), CheckLabel));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(derived);
            CryptographicOperations.ZeroMemory(password);
        }
    }

    internal static byte[] Nonce(long counter, bool last)
    {
        var nonce = new byte[NonceSize];
        BinaryPrimitives.WriteInt64BigEndian(nonce.AsSpan(3, 8), counter);
        nonce[^1] = last ? (byte)1 : (byte)0;
        return nonce;
    }

    internal static async Task<int> ReadFullyAsync(Stream input, Memory<byte> buffer, CancellationToken ct)
    {
        var total = 0;
        while (total < buffer.Length)
        {
            var read = await input.ReadAsync(buffer[total..], ct);
            if (read == 0)
                break;
            total += read;
        }

        return total;
    }

    /// <summary>Writes plaintext in encrypted parts. Only <see cref="FinishAsync"/> writes the last part, so an export that fails reads as cut short.</summary>
    public sealed class EncryptingStream : Stream
    {
        private readonly Stream _output;
        private readonly AesGcm _aes;
        private readonly byte[] _key;
        private readonly byte[] _associated;
        private readonly byte[] _buffer;
        private int _filled;
        private long _counter;
        private bool _finished;

        internal EncryptingStream(Stream output, byte[] key, byte[] associated, int chunkSize)
        {
            _output = output;
            _key = key;
            _aes = new AesGcm(key, TagSize);
            _associated = associated;
            _buffer = new byte[chunkSize];
        }

        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default)
        {
            ObjectDisposedException.ThrowIf(_finished, this);
            while (data.Length > 0)
            {
                // A full part is written only once more follows, so the last part may be full.
                if (_filled == _buffer.Length)
                    await EmitAsync(last: false, ct);
                var take = Math.Min(data.Length, _buffer.Length - _filled);
                data[..take].CopyTo(_buffer.AsMemory(_filled));
                _filled += take;
                data = data[take..];
            }
        }

        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct) =>
            WriteAsync(buffer.AsMemory(offset, count), ct).AsTask();

        /// <summary>Writes the last part. Without it the file reads as cut short.</summary>
        public async Task FinishAsync(CancellationToken ct)
        {
            await EmitAsync(last: true, ct);
            _finished = true;
            await _output.FlushAsync(ct);
        }

        private async Task EmitAsync(bool last, CancellationToken ct)
        {
            var frame = new byte[5 + _filled + TagSize];
            frame[0] = last ? (byte)1 : (byte)0;
            BinaryPrimitives.WriteInt32BigEndian(frame.AsSpan(1), _filled + TagSize);
            _aes.Encrypt(Nonce(_counter, last), _buffer.AsSpan(0, _filled), frame.AsSpan(5, _filled), frame.AsSpan(5 + _filled, TagSize), _associated);
            CryptographicOperations.ZeroMemory(_buffer.AsSpan(0, _filled));
            await _output.WriteAsync(frame, ct);
            _counter++;
            _filled = 0;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _aes.Dispose();
                CryptographicOperations.ZeroMemory(_key);
                CryptographicOperations.ZeroMemory(_buffer);
            }

            base.Dispose(disposing);
        }

        public override ValueTask DisposeAsync()
        {
            Dispose(true);
            GC.SuppressFinalize(this);
            return ValueTask.CompletedTask;
        }

        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => !_finished;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override Task FlushAsync(CancellationToken ct) => Task.CompletedTask;
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();

        // Responses refuse synchronous writes; everything here writes asynchronously.
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException("Write the backup asynchronously.");
    }

    /// <summary>Reads the plaintext back, one authenticated part at a time. Reading past the last part checks that nothing follows it.</summary>
    public sealed class DecryptingStream : Stream
    {
        private readonly Stream _input;
        private readonly AesGcm _aes;
        private readonly byte[] _key;
        private readonly byte[] _associated;
        private readonly int _chunkSize;
        private byte[] _plain = [];
        private int _position;
        private int _length;
        private long _counter;
        private bool _last;
        private bool _ended;

        internal DecryptingStream(Stream input, byte[] key, byte[] associated, int chunkSize, int formatVersion)
        {
            _input = input;
            _key = key;
            _aes = new AesGcm(key, TagSize);
            _associated = associated;
            _chunkSize = chunkSize;
            FormatVersion = formatVersion;
        }

        /// <summary>The format the header names, so the content is read the way it was written.</summary>
        public int FormatVersion { get; }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            while (_position == _length)
            {
                if (_last)
                {
                    await EndAsync(ct);
                    return 0;
                }

                await NextAsync(ct);
            }

            var take = Math.Min(buffer.Length, _length - _position);
            _plain.AsMemory(_position, take).CopyTo(buffer);
            _position += take;
            return take;
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) =>
            ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();

        /// <summary>Reads to the end, so a file cut short or with something after its last part is found out.</summary>
        public async Task DrainAsync(CancellationToken ct)
        {
            var sink = new byte[16 * 1024];
            while (await ReadAsync(sink, ct) > 0)
            {
            }
        }

        private async Task NextAsync(CancellationToken ct)
        {
            var head = new byte[5];
            var read = await ReadFullyAsync(_input, head, ct);
            if (read < head.Length)
                throw new BackupException(BackupFailures.Truncated, "The backup is cut short: it ends before its last part.");
            var last = head[0] switch
            {
                0 => false,
                1 => true,
                _ => throw new BackupException(BackupFailures.Corrupt, $"Part {_counter + 1} of the backup is damaged."),
            };
            var length = BinaryPrimitives.ReadInt32BigEndian(head.AsSpan(1));
            // Every part but the last holds exactly one chunk.
            if (length < TagSize || length > _chunkSize + TagSize || !last && length != _chunkSize + TagSize)
                throw new BackupException(BackupFailures.Corrupt, $"Part {_counter + 1} of the backup is damaged.");
            var frame = new byte[length];
            if (await ReadFullyAsync(_input, frame, ct) < length)
                throw new BackupException(BackupFailures.Truncated, "The backup is cut short: it ends inside a part.");
            var plain = new byte[length - TagSize];
            try
            {
                _aes.Decrypt(Nonce(_counter, last), frame.AsSpan(0, plain.Length), frame.AsSpan(plain.Length), plain, _associated);
            }
            catch (AuthenticationTagMismatchException e)
            {
                throw new BackupException(BackupFailures.Corrupt, $"Part {_counter + 1} of the backup does not authenticate: the file was changed or damaged.", e);
            }

            CryptographicOperations.ZeroMemory(_plain);
            (_plain, _position, _length, _last) = (plain, 0, plain.Length, last);
            _counter++;
        }

        private async Task EndAsync(CancellationToken ct)
        {
            if (_ended)
                return;
            var probe = new byte[1];
            if (await _input.ReadAsync(probe, ct) > 0)
                throw new BackupException(BackupFailures.Corrupt, "The backup has data after its last part.");
            _ended = true;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _aes.Dispose();
                CryptographicOperations.ZeroMemory(_key);
                CryptographicOperations.ZeroMemory(_plain);
            }

            base.Dispose(disposing);
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        // Reading is asynchronous throughout; the synchronous path exists for Stream's contract only.
        public override int Read(byte[] buffer, int offset, int count) => ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();
    }
}

public sealed record BackupKdf(string Name, int Iterations, byte[] Salt);

/// <summary>The plaintext header. Nothing in it is secret; all of it is checked before the content is read.</summary>
public sealed record BackupHeader(
    int FormatVersion,
    BackupKdf Kdf,
    string Cipher,
    int ChunkSize,
    byte[] Check);

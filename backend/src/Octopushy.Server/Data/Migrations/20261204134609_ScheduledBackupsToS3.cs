using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Octopushy.Server.Data.Migrations
{
    /// <summary>
    /// Scheduled backups may go to an S3 bucket in place of the mounted directory. A saved schedule keeps the directory, and
    /// gets the defaults of the S3 settings: region <c>us-east-1</c>, path-style addressing, and deleting old backups. Its
    /// columns keep those defaults, which the server always overwrites. See docs/backups.md.
    /// </summary>
    public partial class ScheduledBackupsToS3 : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "destination",
                table: "backup_schedule",
                type: "character varying(16)",
                maxLength: 16,
                nullable: false,
                defaultValue: "directory");

            migrationBuilder.AddColumn<string>(
                name: "last_prune_warning",
                table: "backup_schedule",
                type: "character varying(300)",
                maxLength: 300,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "s3_access_key_id",
                table: "backup_schedule",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "s3_bucket",
                table: "backup_schedule",
                type: "character varying(63)",
                maxLength: 63,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "s3_certificate_sha256",
                table: "backup_schedule",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "s3_delete_old",
                table: "backup_schedule",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<string>(
                name: "s3_endpoint",
                table: "backup_schedule",
                type: "character varying(255)",
                maxLength: 255,
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "s3_path_style",
                table: "backup_schedule",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<string>(
                name: "s3_prefix",
                table: "backup_schedule",
                type: "character varying(512)",
                maxLength: 512,
                nullable: false,
                defaultValue: "");

            migrationBuilder.AddColumn<string>(
                name: "s3_region",
                table: "backup_schedule",
                type: "character varying(64)",
                maxLength: 64,
                nullable: false,
                defaultValue: "us-east-1");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "destination",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "last_prune_warning",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_access_key_id",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_bucket",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_certificate_sha256",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_delete_old",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_endpoint",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_path_style",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_prefix",
                table: "backup_schedule");

            migrationBuilder.DropColumn(
                name: "s3_region",
                table: "backup_schedule");
        }
    }
}

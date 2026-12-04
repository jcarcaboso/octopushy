using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Octopushy.Server.Data.Migrations
{
    /// <summary>
    /// A webhook saved with the kinds that were the default before backups is sent the backup kinds too, which are default now:
    /// <c>backup-created</c>, <c>system-restored</c>, <c>backup-failed</c> and <c>backup-schedule-changed</c>. Kinds an operator
    /// chose are left as they are. See docs/notifications.md.
    /// </summary>
    public partial class WebhookBackupKinds : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // The same set in any order: kinds saved by the default are in its order, kinds ticked in the order of all kinds.
            migrationBuilder.Sql("""
                UPDATE webhook
                SET kinds = kinds || ARRAY['backup-created', 'system-restored', 'backup-failed', 'backup-schedule-changed']::text[]
                WHERE kinds @> ARRAY['run-approval', 'run-failed', 'run-uncertain', 'agent-offline', 'agent-online', 'agent-update-failed']::text[]
                  AND kinds <@ ARRAY['run-approval', 'run-failed', 'run-uncertain', 'agent-offline', 'agent-online', 'agent-update-failed']::text[];
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE webhook
                SET kinds = array_remove(array_remove(array_remove(array_remove(kinds,
                    'backup-created'), 'system-restored'), 'backup-failed'), 'backup-schedule-changed')
                WHERE kinds @> ARRAY['run-approval', 'run-failed', 'run-uncertain', 'agent-offline', 'agent-online', 'agent-update-failed', 'backup-created', 'system-restored', 'backup-failed', 'backup-schedule-changed']::text[]
                  AND kinds <@ ARRAY['run-approval', 'run-failed', 'run-uncertain', 'agent-offline', 'agent-online', 'agent-update-failed', 'backup-created', 'system-restored', 'backup-failed', 'backup-schedule-changed']::text[];
                """);
        }
    }
}

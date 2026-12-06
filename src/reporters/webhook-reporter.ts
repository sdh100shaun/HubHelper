import chalk from 'chalk';
import { describeRole, describeVerdict } from '../services/webhooks/alert-builder.js';
import type { DeliveryResult } from '../services/webhooks/notifiers/types.js';
import type { ProtectionAlert, ProtectionChange, SenderRole } from '../services/webhooks/types.js';

const RULE = '━'.repeat(60);

function time(iso: string): string {
  return new Date(iso).toISOString().slice(11, 19);
}

/** Console output for `watch --mode webhook`. */
export class WebhookReporter {
  constructor(private readonly verbose = false) {}

  printHeader(
    relayHost: string,
    organisations: string[],
    alertOn: string,
    notify?: string,
    complianceProfile?: string
  ): void {
    console.log(chalk.bold(`\n${RULE}`));
    console.log(chalk.bold.cyan('  HubHelper — Webhook Org Monitor'));
    console.log(chalk.bold(RULE));
    console.log(`  ${chalk.white('Relay:')} ${chalk.cyan(relayHost)}`);
    console.log(
      `  ${chalk.white('Organisations:')} ${chalk.cyan(organisations.length > 0 ? organisations.join(', ') : 'all')}`
    );
    console.log(
      `  ${chalk.white('Alert on:')} ${chalk.cyan(alertOn === 'all' ? 'every sender' : 'owners')}`
    );
    console.log(`  ${chalk.white('Compliance check:')} ${chalk.cyan(complianceProfile ?? 'off')}`);
    console.log(`  ${chalk.white('Forward alerts:')} ${chalk.cyan(notify ?? 'no (console only)')}`);
    console.log(chalk.bold(`${RULE}\n`));
  }

  printStatus(status: 'connected' | 'reconnecting', detail?: string): void {
    if (status === 'connected') {
      console.log(chalk.green('● Connected to relay — waiting for changes (Ctrl-C to stop)'));
    } else {
      console.log(chalk.yellow(`○ Relay disconnected${detail ? `: ${detail}` : ''}`));
    }
  }

  printAlert(alert: ProtectionAlert, deliveries: DeliveryResult[] = []): void {
    const label =
      alert.severity === 'high' ? chalk.red.bold('ALERT high') : chalk.yellow('ALERT medium');
    console.log(`${chalk.gray(time(alert.occurredAt))} ${label} ${chalk.bold(alert.title)}`);
    console.log(`  ${alert.summary}`);
    if (alert.compliance) {
      const colour =
        alert.compliance.status === 'compliant'
          ? chalk.green
          : alert.compliance.status === 'non-compliant'
            ? chalk.red
            : chalk.gray;
      console.log(`  ${colour(describeVerdict(alert.compliance))}`);
    }
    if (alert.links.setting) console.log(`  ${chalk.gray('Setting:')}   ${alert.links.setting}`);
    console.log(`  ${chalk.gray('Audit log:')} ${alert.links.auditLog}`);
    for (const delivery of deliveries) {
      const state = delivery.ok ? chalk.green('sent') : chalk.red(`failed (${delivery.error})`);
      console.log(`  ${chalk.gray(`→ ${delivery.destination} (${delivery.channel}):`)} ${state}`);
    }
    console.log('');
  }

  /** Changes that did not warrant an alert; shown only with --verbose. */
  printLogged(change: ProtectionChange, role: SenderRole): void {
    if (!this.verbose) return;
    const where = change.repository ?? change.organisation;
    console.log(
      chalk.gray(
        `${time(change.occurredAt)} logged ${change.event}.${change.action} in ${where} by ${change.sender.login} (${describeRole(role)})`
      )
    );
  }

  printDebug(message: string): void {
    if (this.verbose) console.log(chalk.gray(message));
  }

  printWarning(message: string): void {
    console.warn(chalk.yellow(`⚠ ${message}`));
  }
}

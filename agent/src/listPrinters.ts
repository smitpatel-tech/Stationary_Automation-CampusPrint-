/**
 * listPrinters.ts  — `npm run printers`
 * Lists OS-installed printer names so you can copy the exact string into
 * os_printer_name in the manager dashboard.
 *
 * Stage 6.5 will expand this with real pdf-to-printer integration.
 */

import { execSync } from 'node:child_process';

function listPrinters(): string[] {
  const platform = process.platform;
  try {
    if (platform === 'win32') {
      const out = execSync(
        'powershell -Command "Get-Printer | Select-Object -ExpandProperty Name"',
        { encoding: 'utf8' }
      );
      return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    } else {
      // macOS / Linux — CUPS
      const out = execSync('lpstat -p', { encoding: 'utf8' });
      return out
        .split(/\r?\n/)
        .filter(line => line.startsWith('printer '))
        .map(line => line.split(/\s+/)[1] ?? '')
        .filter(Boolean);
    }
  } catch {
    return [];
  }
}

const printers = listPrinters();

console.log('━'.repeat(50));
console.log(' Installed OS printers');
console.log('━'.repeat(50));

if (printers.length === 0) {
  console.log('  (none found — safe to skip Stage 6.5 for now)');
} else {
  printers.forEach((name, i) => console.log(`  ${i + 1}. ${name}`));
  console.log('\nCopy one of these exact strings into os_printer_name in the manager dashboard.');
}

console.log('─'.repeat(50));

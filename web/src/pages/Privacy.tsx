import { Link } from 'react-router-dom';
import Logo from '../components/Logo';

/**
 * Notice to employees under the Digital Personal Data Protection Act, 2023 (India).
 * Public on purpose: the people whose laptops are managed must be able to read it without a dashboard account.
 * Keep this in step with what the agent actually collects (desktop-agent/AgentCore.cs) and the retention in worker/src/sweep.js.
 */
const ROWS: [string, string, string][] = [
  ['Laptop details', 'Name, serial number, model, Windows version, processor, memory, disk space, uptime, agent version', 'Asset register, support, patch planning'],
  ['Security settings', 'BitLocker, firewall and Microsoft Defender status, screen-lock timeout, names of local accounts without a password', 'Checking the laptop against company security policy'],
  ['Signed-in user', 'Windows user name currently signed in, and the list of local account names', 'Support, password resets requested by you or your manager'],
  ['Installed software', 'Names and versions of installed programs', 'Licence compliance, finding vulnerable software'],
  ['Application usage', 'Name of the app in the foreground and the minutes it was in use, per day. Not window titles, keystrokes, screenshots, files, browsing history or messages', 'Licence planning and productivity reporting agreed with management'],
  ['Windows problems', 'Critical and error entries from the Windows System and Application logs', 'Finding failing hardware and software'],
  ['Approximate location', 'City and region of the internet connection the laptop uses, from Cloudflare. Not GPS', 'Finding a lost or stolen laptop'],
];

export default function Privacy() {
  return (
    <div style={{ maxWidth: 860, margin: '0 auto', padding: '40px 24px 80px', lineHeight: 1.6 }}>
      <Link to="/"><Logo /></Link>
      <h1 style={{ fontSize: 28, margin: '28px 0 6px' }}>Privacy notice: Ellora MDM</h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 14, marginBottom: 28 }}>
        For employees and contractors of Ellora EPC Pvt. Ltd. who use a company laptop. Issued under the Digital Personal Data Protection Act, 2023.
      </p>

      <Section title="Who is responsible">
        Ellora EPC Pvt. Ltd. is the Data Fiduciary for the data described here. The IT department runs Ellora MDM, the system that manages company laptops.
      </Section>

      <Section title="What is collected, and why">
        <p>The Ellora MDM agent installed on your company laptop sends the following to the company's management service. Nothing is collected from personal devices.</p>
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table>
            <thead><tr><th>Data</th><th>What exactly</th><th>Purpose</th></tr></thead>
            <tbody>
              {ROWS.map(([a, b, c]) => (
                <tr key={a} style={{ cursor: 'default' }}><td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{a}</td><td>{b}</td><td>{c}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Actions IT can take on the laptop">
        Lock the screen; restart it after a 5-minute warning; reset the password of a local account; turn on lost mode, which locks the
        laptop and shows a return message; and, for a lost or stolen laptop, erase it back to factory settings. Every action is
        recorded in an audit log with the name of the administrator who took it. Erasing a laptop needs the administrator to retype
        the laptop's name and their own password.
      </Section>

      <Section title="How long it is kept">
        <ul style={{ paddingLeft: 20 }}>
          <li>Application usage: 90 days.</li>
          <li>Windows problem reports: 30 days.</li>
          <li>Administrator audit log: 1 year.</li>
          <li>Laptop details, security settings and software list: while the laptop is managed. When a laptop is retired, its record is kept as an asset history and can be deleted on request.</li>
        </ul>
      </Section>

      <Section title="Who can see it, and where it is stored">
        Only IT staff given access in Ellora MDM, each limited to the modules they need. The service runs on Cloudflare's network
        and database (Cloudflare acts as Data Processor). Data is encrypted in transit; passwords set by a reset are encrypted so that only the target laptop can read them,
        and are deleted once applied. The data is not sold or used for advertising.
      </Section>

      <Section title="Your rights">
        You can ask to see the data held about your laptop, ask for wrong data to be corrected, ask for data to be erased when it is no
        longer needed for the purposes above, and nominate someone to act for you. Raise a request or a grievance with the IT department
        through the usual IT support channel, or with HR. If you are not satisfied with the response, you can complain to the Data Protection Board of India.
      </Section>

      <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 36 }}>
        Last updated 14 December 2026. This notice changes when the data collected changes.
      </p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 26 }}>
      <h2 style={{ fontSize: 18, marginBottom: 8 }}>{title}</h2>
      <div style={{ fontSize: 15 }}>{children}</div>
    </section>
  );
}

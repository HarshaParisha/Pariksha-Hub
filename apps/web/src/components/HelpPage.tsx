import { BOARD_NAME, PORTAL_NAME } from '@pariksha/contracts';
import { ArrowRightIcon, BrandCrest, CheckCircleIcon } from './Icons';

interface HelpPageProps {
  isAuthenticated: boolean;
  onNavigate: (path: string) => void;
}

export function HelpPage({ isAuthenticated, onNavigate }: HelpPageProps) {
  function go(event: React.MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <div className="ph-site">
      <header className="ph-subbar">
        <div className="ph-wrap ph-subbar-inner">
          <a href="/" className="ph-brand" onClick={(e) => go(e, '/')}>
            <BrandCrest />
            <span className="ph-brand-name">{PORTAL_NAME}</span>
          </a>
          <nav className="ph-subbar-nav" aria-label="Help page navigation">
            <a href="/" onClick={(e) => go(e, '/')}>Home</a>
            <a href="/verify" onClick={(e) => go(e, '/verify')}>Verify a card</a>
            <a
              href={isAuthenticated ? '/portal' : '/signup'}
              className="ph-nav-cta"
              onClick={(e) => go(e, isAuthenticated ? '/portal' : '/signup')}
            >
              {isAuthenticated ? 'Dashboard' : 'Create account'}
            </a>
          </nav>
        </div>
      </header>

      <main className="ph-band ph-band--white">
        <div className="ph-wrap ph-help-stack">
          <div>
            <p className="ph-kicker">Candidate help</p>
            <h1 className="ph-h1-sm">Guides for applying, paying, downloading cards and reading results</h1>
            <p className="ph-lead" style={{ maxWidth: 660 }}>
              Plain guidance for candidates and parents using the {BOARD_NAME} portal. No real money or real identity documents are required.
            </p>
          </div>

          <section id="checklist" className="ph-help-block">
            <h2>Application checklist</h2>
            <p>Have these ready before you submit your application:</p>
            <ul className="ph-checklist">
              <li><CheckCircleIcon size={16} /><span>Your full name as you want it printed on the admit card.</span></li>
              <li><CheckCircleIcon size={16} /><span>Date of birth (candidates must be at least 18 years old during simulated validation).</span></li>
              <li><CheckCircleIcon size={16} /><span>Three distinct exam district preferences ranked from first choice to third choice.</span></li>
              <li><CheckCircleIcon size={16} /><span>Any accessibility requirement such as a ground-floor seat or scribe support.</span></li>
              <li><CheckCircleIcon size={16} /><span>A recent photograph (up to 2 MB), or use the built-in sample photo placeholder.</span></li>
            </ul>
            <a
              href={isAuthenticated ? '/portal/apply' : '/signup'}
              className="ph-link-arrow"
              onClick={(e) => go(e, isAuthenticated ? '/portal/apply' : '/signup')}
            >
              {isAuthenticated ? 'Go to application form' : 'Create account to apply'}
              <ArrowRightIcon size={14} />
            </a>
          </section>

          <section id="payments" className="ph-help-block">
            <h2>Fees and pending payments</h2>
            <p>
              The examination fee is ₹500 (simulated payment in this environment). If a gateway call times out, the status stays pending and the portal shows "We're checking your payment". Do not initiate a second payment while status is unresolved. Retries and duplicate callbacks always keep the same payment reference so you are never charged twice.
            </p>
          </section>

          <section id="cards" className="ph-help-block">
            <h2>Admit cards and verification</h2>
            <p>
              Centre allocation runs after fee confirmation and respects district preferences, seat capacity and accessibility pools. Admit card PDFs are prepared separately in the background. When ready, you can download your current PDF from your portal. If an older card is replaced due to a centre cancellation or updated photo, its QR reference shows as invalid on the public verification page.
            </p>
            <a href="/verify" className="ph-link-arrow" onClick={(e) => go(e, '/verify')}>
              Open public verification page
              <ArrowRightIcon size={14} />
            </a>
          </section>

          <section id="results" className="ph-help-block">
            <h2>Results and answer key revisions</h2>
            <p>
              Results show "Result not yet published" until every answer sheet and final answer key is ready and officially released. Marks across the three shifts are normalised to two decimal places. If the board later revises an answer key or drops a question, a new numbered revision is published and your result screen explains the exact change between your previous and current marks.
            </p>
          </section>

          <section id="accessibility" className="ph-help-block">
            <h2>Accessibility guidance</h2>
            <p>
              Candidates who need a ground-floor examination room or scribe assistance can declare those needs on their application form. Accessible seats are allocated from a dedicated protected pool before general seats are assigned so general applicants cannot exhaust accessible capacity.
            </p>
          </section>

          <section id="privacy" className="ph-help-block">
            <h2>Privacy notice</h2>
            <p>
              Signed-in candidates can access only their own profile, application, fee receipt, admit card PDF and result. Public verification endpoints accept opaque QR and selection references and confirm validity without returning personal names, photographs or answer sheets. This environment runs strictly on fictional assessment data.
            </p>
          </section>
        </div>
      </main>

      <footer className="ph-footer">
        <div className="ph-wrap ph-footer-bottom" style={{ borderTop: 'none', paddingTop: 0 }}>
          <span>{PORTAL_NAME}, {BOARD_NAME}. Fictional demonstration data with simulated payments.</span>
          <a href="/technical-demo" className="ph-footer-discreet" onClick={(e) => go(e, '/technical-demo')}>
            Technical demo
          </a>
        </div>
      </footer>
    </div>
  );
}

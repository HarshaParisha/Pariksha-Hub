import { BOARD_NAME, PORTAL_NAME } from '@pariksha/contracts';
import type { ExamInfo } from '../types/exam';
import { ArrowRightIcon, BrandCrest, CheckCircleIcon } from './Icons';

interface NotificationPageProps {
  exam: ExamInfo | null;
  serverNowIst: string;
  isAuthenticated: boolean;
  hasExistingApplication: boolean;
  resumePath: string;
  onNavigate: (path: string) => void;
}

export function NotificationPage({
  exam,
  serverNowIst,
  isAuthenticated,
  hasExistingApplication,
  resumePath,
  onNavigate,
}: NotificationPageProps) {
  function go(e: React.MouseEvent<HTMLAnchorElement>, path: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigate(path);
  }

  const applyPath = isAuthenticated && hasExistingApplication
    ? resumePath
    : `/portal/apply?exam=${encodeURIComponent(exam?.examId || 'SSRB-CET-2026')}`;
  const isOpen = exam?.registrationState === 'OPEN';

  return (
    <div className="ph-site">
      <header className="ph-subbar">
        <div className="ph-wrap ph-subbar-inner">
          <a href="/" className="ph-brand" onClick={(e) => go(e, '/')}>
            <BrandCrest />
            <span className="ph-brand-name">{PORTAL_NAME}</span>
          </a>
          <nav className="ph-subbar-nav" aria-label="Notification navigation">
            <a href="/" onClick={(e) => go(e, '/')}>Home</a>
            <a href="/help" onClick={(e) => go(e, '/help')}>Candidate help</a>
            <a href="/verify" onClick={(e) => go(e, '/verify')}>Verify a card</a>
            <a
              href={isAuthenticated ? resumePath : '/signin'}
              className="ph-nav-cta"
              onClick={(e) => go(e, isAuthenticated ? resumePath : '/signin')}
            >
              {isAuthenticated ? 'Portal' : 'Sign in'}
            </a>
          </nav>
        </div>
      </header>

      <main className="ph-band ph-band--white">
        <div className="ph-wrap ph-help-stack">
          <div>
            <p className="ph-kicker">{exam?.boardName || BOARD_NAME}</p>
            <h1 className="ph-h1-sm">{exam?.title || 'Saptagiri Combined State Services Examination 2026'}</h1>
            <p className="ph-lead">
              {exam?.shortDescription || 'Combined written recruitment examination across 30 districts of Saptagiri.'}
            </p>
            <div style={{ marginTop: 18, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className={`ph-badge ${isOpen ? 'ph-badge--ok' : 'ph-badge--warn'}`}>
                {exam?.registrationLabel || 'Loading schedule'}
              </span>
              {serverNowIst && (
                <span style={{ fontSize: 13.5, color: '#586676' }}>Portal clock: {serverNowIst}</span>
              )}
            </div>
            <div style={{ marginTop: 22, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {isOpen || hasExistingApplication ? (
                <a href={applyPath} className="ph-btn-primary" onClick={(e) => go(e, applyPath)}>
                  {hasExistingApplication ? 'Resume application' : 'Apply for this exam'}
                  <ArrowRightIcon size={15} />
                </a>
              ) : (
                <span className="ph-badge ph-badge--warn">
                  {exam?.registrationState === 'OPENING_SOON'
                    ? `Applications open on ${exam.registrationOpensIst}`
                    : 'New registrations are currently closed'}
                </span>
              )}
              <a href="/" className="ph-btn-outline" onClick={(e) => go(e, '/')}>
                Back to overview
              </a>
            </div>
          </div>

          <section className="ph-help-block">
            <h2>Schedule and examination format</h2>
            <p>{exam?.examModeDescription}</p>
            <dl className="ph-dl">
              <dt>Exam code</dt><dd>{exam?.examId}</dd>
              <dt>Posts covered</dt><dd>{exam?.vacanciesApprox}</dd>
              <dt>Registration opens</dt><dd>{exam?.registrationOpensIst}</dd>
              <dt>Registration closes</dt><dd>{exam?.registrationClosesIst}</dd>
              <dt>Fee deadline</dt><dd>{exam?.feeDeadlineIst}</dd>
              <dt>Written exam shifts</dt>
              <dd>
                {(exam?.shifts || []).map((s) => `${s.name}: ${s.examDate} (${s.startTimeIst} to ${s.endTimeIst})`).join('; ')}
              </dd>
              <dt>Paper scoring rule</dt>
              <dd>150 questions per shift: +1 for correct, -0.25 for wrong, 0 for blank, and +1 for all candidates if a question is dropped.</dd>
            </dl>
          </section>

          <section className="ph-help-block">
            <h2>Eligibility, fee and waiver (fictional demo rules)</h2>
            <dl className="ph-dl">
              <dt>Minimum age</dt>
              <dd>
                {exam?.eligibilityRules.minimumAgeYears || 18} to {exam?.eligibilityRules.maximumAgeYears || 38} years as of {exam?.eligibilityRules.ageReferenceDate || '2027-01-01'} (fictional demo rule).
              </dd>
              <dt>Qualification</dt><dd>{exam?.eligibilityRules.qualification}</dd>
              <dt>Examination fee</dt><dd>{exam?.feeDisplay || '₹500'} (simulated payment in this environment; no real money is collected).</dd>
              <dt>Fee waiver</dt><dd>{exam?.eligibilityRules.waiverEligibility}</dd>
            </dl>
          </section>

          <section className="ph-help-block">
            <h2>Application checklist, preferences and accessibility</h2>
            <ul className="ph-checklist">
              <li><CheckCircleIcon size={16} /><span>Complete your name and date of birth matching your application profile.</span></li>
              <li><CheckCircleIcon size={16} /><span>Select three distinct exam districts in preference order (first choice to third choice). Seats are assigned by preference rank first, then application submission time.</span></li>
              <li><CheckCircleIcon size={16} /><span>Declare ground-floor seating or scribe support if required. Reserved accessible seats are protected from general seat allocation.</span></li>
              <li><CheckCircleIcon size={16} /><span>Attach a photograph (PNG, JPG or sample placeholder). Updated photographs trigger an urgent admit card reissue if a seat was already assigned.</span></li>
            </ul>
          </section>
        </div>
      </main>

      <footer className="ph-footer">
        <div className="ph-wrap ph-footer-bottom" style={{ borderTop: 'none', paddingTop: 0 }}>
          <span>{PORTAL_NAME}, {BOARD_NAME}. Fictional exam calendar and eligibility rules for demonstration.</span>
          <a href="/technical-demo" className="ph-footer-discreet" onClick={(e) => go(e, '/technical-demo')}>
            Technical demo
          </a>
        </div>
      </footer>
    </div>
  );
}

import { useState } from 'react';
import { BOARD_NAME, PORTAL_NAME } from '@pariksha/contracts';
import { formatIst } from '../api';
import type { ExamInfo, ReleaseStatusPayload } from '../types/exam';
import {
  ArrowRightIcon,
  AwardCheckIcon,
  BrandCrest,
  ChevronDownIcon,
  CloseIcon,
  FileTextIcon,
  MenuIcon,
  ShieldCheckIcon,
  TicketIcon,
} from './Icons';

interface HomePageProps {
  exam: ExamInfo | null;
  serverNowIst: string;
  releaseStatus: ReleaseStatusPayload | null;
  isAuthenticated: boolean;
  hasExistingApplication: boolean;
  resumePath: string;
  onNavigate: (path: string) => void;
}

const STAGES = [
  {
    num: '01',
    title: 'Apply',
    text: 'Check eligibility dates, pick three preferred exam districts, note ground-floor or scribe needs and upload your photograph.',
  },
  {
    num: '02',
    title: 'Pay the fee',
    text: 'Pay ₹500 once (or record an approved full fee waiver). Pending gateway responses are checked before any retry is allowed.',
  },
  {
    num: '03',
    title: 'Centre and admit card',
    text: 'After the board assigns centres and authorises cards, download your official admit card with your photo and QR reference.',
  },
  {
    num: '04',
    title: 'Result',
    text: 'Once all paper sheets are scored and officially published, view your normalised mark, rank and any revision explanation.',
  },
] as const;

const FAQS = [
  {
    q: 'What if my payment is pending?',
    a: 'Do not pay a second time while gateway confirmation is unresolved. ParikshaHub shows "We\'re checking your payment" and reconciles callbacks against the same payment reference.',
  },
  {
    q: 'When can I download my admit card?',
    a: 'Seat allocation and card generation are run by the Examination Controller after fee confirmation. Your download button appears as soon as the admit card PDF is ready.',
  },
  {
    q: 'What happens if an answer key changes after results?',
    a: 'Corrected results are published as a new numbered revision with an explicit reason and a side-by-side comparison of your previous and updated marks.',
  },
  {
    q: 'Is real money or real identity verification used here?',
    a: 'No. This portal runs on fictional exam data for the Saptagiri State Recruitment Board with simulated payments, simulated scanning and local email-password accounts.',
  },
] as const;

export function HomePage({
  exam,
  serverNowIst,
  releaseStatus,
  isAuthenticated,
  hasExistingApplication,
  resumePath,
  onNavigate,
}: HomePageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  function go(event: React.MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(path);
  }

  const examId = exam?.examId || 'SSRB-CET-2026';
  const applyTarget = isAuthenticated && hasExistingApplication
    ? resumePath
    : `/portal/apply?exam=${encodeURIComponent(examId)}`;
  const isOpen = exam?.registrationState === 'OPEN';
  const regBadgeClass = isOpen ? 'ph-badge--ok' : 'ph-badge--warn';

  const resultScheduleText = releaseStatus?.published
    ? `Demo cohort Revision ${releaseStatus.currentRevisionNumber} published (${formatIst(releaseStatus.publishedAt)}). Individual results show "Result not yet published" until included in a published revision.`
    : releaseStatus?.scheduledReleaseAt
      ? `Scheduled for ${formatIst(releaseStatus.scheduledReleaseAt)}`
      : exam?.resultReleaseNote || 'To be announced';

  return (
    <div className="ph-site">
      <div className="ph-hero-shell">
        <div className="ph-hero-card">
          <div className="ph-sky-layer" aria-hidden="true" />

          <header className="ph-topbar">
            <a href="/" className="ph-brand" onClick={(e) => go(e, '/')}>
              <BrandCrest />
              <span className="ph-brand-copy">
                <span className="ph-brand-name">{PORTAL_NAME}</span>
                <span className="ph-brand-sub">{BOARD_NAME}</span>
              </span>
            </a>

            <nav className="ph-nav-desktop" aria-label="Primary navigation">
              <a href="#exam-overview" className="ph-nav-item" onClick={() => setMobileMenuOpen(false)}>
                How it works
              </a>
              <a href="/help" className="ph-nav-item" onClick={(e) => go(e, '/help')}>
                Candidate help
              </a>
              <a href="/signin" className="ph-nav-item" onClick={(e) => go(e, isAuthenticated ? resumePath : '/signin')}>
                {isAuthenticated ? 'My portal' : 'Sign in'}
              </a>
              <a
                href={isAuthenticated ? resumePath : `/signup?next=${encodeURIComponent(`/portal/apply?exam=${examId}`)}`}
                className="ph-nav-cta"
                onClick={(e) =>
                  go(
                    e,
                    isAuthenticated
                      ? resumePath
                      : `/signup?next=${encodeURIComponent(`/portal/apply?exam=${examId}`)}`
                  )
                }
              >
                {isAuthenticated ? (hasExistingApplication ? 'Resume application' : 'Apply now') : 'Create account'}
              </a>
            </nav>

            <button
              type="button"
              className="ph-menu-btn"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <CloseIcon size={20} /> : <MenuIcon size={20} />}
            </button>
          </header>

          {mobileMenuOpen && (
            <nav className="ph-nav-mobile" aria-label="Mobile navigation">
              <a href="#exam-overview" className="ph-nav-mobile-link" onClick={() => setMobileMenuOpen(false)}>
                How it works
              </a>
              <a href="/notification" className="ph-nav-mobile-link" onClick={(e) => go(e, '/notification')}>
                Exam notification
              </a>
              <a href="/help" className="ph-nav-mobile-link" onClick={(e) => go(e, '/help')}>
                Candidate help
              </a>
              <a href="/signin" className="ph-nav-mobile-link" onClick={(e) => go(e, isAuthenticated ? resumePath : '/signin')}>
                {isAuthenticated ? 'My portal' : 'Sign in'}
              </a>
              <a
                href={isAuthenticated ? resumePath : `/signup?next=${encodeURIComponent(`/portal/apply?exam=${examId}`)}`}
                className="ph-nav-mobile-cta"
                onClick={(e) =>
                  go(
                    e,
                    isAuthenticated
                      ? resumePath
                      : `/signup?next=${encodeURIComponent(`/portal/apply?exam=${examId}`)}`
                  )
                }
              >
                {isAuthenticated ? (hasExistingApplication ? 'Resume application' : 'Apply for this exam') : 'Create account'}
              </a>
            </nav>
          )}

          <div className="ph-exam-hero">
            <div className="ph-exam-hero-meta">
              <span className={`ph-badge ${regBadgeClass}`}>
                {exam?.registrationLabel || 'Checking schedule'}
              </span>
              {serverNowIst && (
                <span className="ph-exam-clock">Board time: {serverNowIst}</span>
              )}
            </div>

            <h1 className="ph-hero-h1 ph-exam-h1">
              {exam?.title || 'Saptagiri Combined State Services Examination 2026'}
            </h1>

            <p className="ph-exam-desc">
              {exam?.shortDescription ||
                'Combined written recruitment examination for around 3,200 Group B and Group C posts across 30 districts of Saptagiri.'}
            </p>

            <div className="ph-exam-facts" aria-label="Key exam dates and fee">
              <div className="ph-fact-item">
                <small>Registration opens</small>
                <strong>{exam?.registrationOpensIst || '05 Jan 2027, 10:00 am IST'}</strong>
              </div>
              <div className="ph-fact-item">
                <small>Registration closes</small>
                <strong>{exam?.registrationClosesIst || '25 Jan 2027, 11:59 pm IST'}</strong>
              </div>
              <div className="ph-fact-item">
                <small>Fee payment deadline</small>
                <strong>{exam?.feeDeadlineIst || '27 Jan 2027, 11:59 pm IST'}</strong>
              </div>
              <div className="ph-fact-item">
                <small>Written exam dates</small>
                <strong>{exam?.examWindowSummary || '13 Feb 2027 and 14 Feb 2027'}</strong>
              </div>
              <div className="ph-fact-item">
                <small>Examination fee</small>
                <strong>{exam?.feeDisplay || '₹500'} (Full waiver for eligible candidates)</strong>
              </div>
            </div>

            <div className="ph-exam-actions">
              {hasExistingApplication ? (
                <a href={resumePath} className="ph-btn-primary" onClick={(e) => go(e, resumePath)}>
                  Resume application
                  <ArrowRightIcon size={16} />
                </a>
              ) : isOpen || !exam ? (
                <a href={applyTarget} className="ph-btn-primary" onClick={(e) => go(e, applyTarget)}>
                  Apply for this exam
                  <ArrowRightIcon size={16} />
                </a>
              ) : (
                <span className="ph-btn-disabled" aria-disabled="true">
                  {exam.registrationLabel}
                </span>
              )}

              <a href="/notification" className="ph-btn-ghost" onClick={(e) => go(e, '/notification')}>
                View notification
              </a>
            </div>

            <p className="ph-exam-disclaimer">
              Written offline exam on paper OMR sheets. Fictional board and schedule for demonstration; simulated payment collects no real money.
            </p>
          </div>
        </div>
      </div>

      <main>
        {/* 1. Exam overview and important dates */}
        <section id="exam-overview" className="ph-band ph-band--white" aria-labelledby="overview-heading">
          <div className="ph-wrap">
            <div className="ph-band-header">
              <p className="ph-kicker">1. Exam overview and important dates</p>
              <h2 id="overview-heading" className="ph-h2">
                Written examination calendar and process
              </h2>
              <p className="ph-lead">
                {exam?.examModeDescription ||
                  'Offline written examination conducted on paper OMR answer sheets across three shifts over two days.'}
              </p>
            </div>

            <div className="ph-overview-grid">
              <div className="ph-overview-panel">
                <h3>Important dates (IST)</h3>
                <dl className="ph-dl">
                  <dt>Registration opens</dt><dd>{exam?.registrationOpensIst || '05 Jan 2027, 10:00 am IST'}</dd>
                  <dt>Registration closes</dt><dd>{exam?.registrationClosesIst || '25 Jan 2027, 11:59 pm IST'}</dd>
                  <dt>Fee payment deadline</dt><dd>{exam?.feeDeadlineIst || '27 Jan 2027, 11:59 pm IST'}</dd>
                  <dt>Written exam shifts</dt>
                  <dd>
                    {exam?.shifts?.length
                      ? exam.shifts.map((s) => `${s.name}: ${s.examDate} (${s.startTimeIst} to ${s.endTimeIst})`).join(' | ')
                      : '13 Feb 2027 and 14 Feb 2027 (3 shifts)'}
                  </dd>
                  <dt>Admit card download</dt><dd>{exam?.admitCardReleaseNote || 'To be announced'}</dd>
                  <dt>Result publication</dt><dd>{resultScheduleText}</dd>
                </dl>
              </div>

              <div className="ph-overview-stages">
                <h3>Four ordered stages</h3>
                <ol className="ph-stage-compact">
                  {STAGES.map((stage) => (
                    <li key={stage.num} className="ph-stage-compact-row">
                      <span className="ph-stage-num" aria-hidden="true">{stage.num}</span>
                      <div>
                        <strong>{stage.title}</strong>
                        <p>{stage.text}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Exam notification and eligibility */}
        <section className="ph-band ph-band--tint" aria-labelledby="notif-heading">
          <div className="ph-wrap ph-notif-split">
            <div>
              <p className="ph-kicker">2. Exam notification and eligibility</p>
              <h2 id="notif-heading" className="ph-h2">
                Eligibility, fee waiver and district preferences
              </h2>
              <p className="ph-lead">
                Read the full official-style demo notification without creating an account. It sets out the fictional age rule (18 to 38 years), approved full ₹500 fee waiver policy, three ordered district preferences, and ground-floor or scribe accessibility requests.
              </p>
              <div style={{ marginTop: 22, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <a href="/notification" className="ph-btn-outline" onClick={(e) => go(e, '/notification')}>
                  Read full exam notification
                  <ArrowRightIcon size={14} />
                </a>
                <a href="/help#checklist" className="ph-link-arrow" onClick={(e) => go(e, '/help#checklist')}>
                  Application checklist
                  <ArrowRightIcon size={14} />
                </a>
              </div>
            </div>

            <div className="ph-eligibility-box">
              <h3>Key rules at a glance (demo rules)</h3>
              <dl className="ph-dl">
                <dt>Age limit</dt>
                <dd>{exam?.eligibilityRules.minimumAgeYears || 18} to {exam?.eligibilityRules.maximumAgeYears || 38} years as of {exam?.eligibilityRules.ageReferenceDate || '2027-01-01'}</dd>
                <dt>Fee and waiver</dt>
                <dd>{exam?.feeDisplay || '₹500'} standard fee; approved full waiver for eligible candidates</dd>
                <dt>District choices</dt>
                <dd>Three distinct districts selected in preference order</dd>
                <dt>Accessibility</dt>
                <dd>Ground-floor seating and scribe support reserved in protected accessible pools</dd>
              </dl>
            </div>
          </div>
        </section>

        {/* 3. Latest notices */}
        <section className="ph-band ph-band--white" aria-labelledby="notices-heading">
          <div className="ph-wrap">
            <div className="ph-band-header">
              <p className="ph-kicker">3. Latest notices</p>
              <h2 id="notices-heading" className="ph-h2">
                Dated board announcements
              </h2>
            </div>

            <ul className="ph-notice-list">
              {(exam?.notices || []).map((n) => (
                <li key={n.title} className="ph-notice-item">
                  <span className="ph-notice-date">{n.date}</span>
                  <div>
                    <strong>{n.title}</strong>
                    <p>{n.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* 4. Candidate services */}
        <section className="ph-band ph-band--tint" aria-labelledby="services-heading">
          <div className="ph-wrap">
            <div className="ph-band-header">
              <p className="ph-kicker">4. Candidate services</p>
              <h2 id="services-heading" className="ph-h2">
                Direct links for applicants and verification
              </h2>
            </div>

            <div className="ph-services-grid">
              <a
                href={isAuthenticated ? '/portal/apply' : `/signin?next=${encodeURIComponent('/portal/apply')}`}
                className="ph-service-link-row"
                onClick={(e) =>
                  go(e, isAuthenticated ? '/portal/apply' : `/signin?next=${encodeURIComponent('/portal/apply')}`)
                }
              >
                <span className="ph-resource-icon" aria-hidden="true"><FileTextIcon size={18} /></span>
                <div>
                  <strong>Track application</strong>
                  <span>View saved reference number, 30-second demo review state and fee readiness.</span>
                </div>
                <ArrowRightIcon size={15} />
              </a>

              <a
                href={isAuthenticated ? '/portal/card' : `/signin?next=${encodeURIComponent('/portal/card')}`}
                className="ph-service-link-row"
                onClick={(e) =>
                  go(e, isAuthenticated ? '/portal/card' : `/signin?next=${encodeURIComponent('/portal/card')}`)
                }
              >
                <span className="ph-resource-icon" aria-hidden="true"><TicketIcon size={18} /></span>
                <div>
                  <strong>Download admit card</strong>
                  <span>Available once fee is paid, board allocation assigns your seat and the PDF finishes generating.</span>
                </div>
                <ArrowRightIcon size={15} />
              </a>

              <a
                href={isAuthenticated ? '/portal/result' : `/signin?next=${encodeURIComponent('/portal/result')}`}
                className="ph-service-link-row"
                onClick={(e) =>
                  go(e, isAuthenticated ? '/portal/result' : `/signin?next=${encodeURIComponent('/portal/result')}`)
                }
              >
                <span className="ph-resource-icon" aria-hidden="true"><AwardCheckIcon size={18} /></span>
                <div>
                  <strong>Check result</strong>
                  <span>Shows "Result not yet published" until your answer sheet is scored and released.</span>
                </div>
                <ArrowRightIcon size={15} />
              </a>

              <a
                href="/verify"
                className="ph-service-link-row"
                onClick={(e) => go(e, '/verify')}
              >
                <span className="ph-resource-icon" aria-hidden="true"><ShieldCheckIcon size={18} /></span>
                <div>
                  <strong>Verify an admit card</strong>
                  <span>Confirm whether a QR or selection reference is valid without exposing personal details.</span>
                </div>
                <ArrowRightIcon size={15} />
              </a>
            </div>
          </div>
        </section>

        {/* 5. Help FAQ */}
        <section className="ph-band ph-band--white" aria-labelledby="faq-heading">
          <div className="ph-wrap ph-faq-layout">
            <div>
              <p className="ph-kicker">5. Help</p>
              <h2 id="faq-heading" className="ph-h2">
                Common questions
              </h2>
              <p className="ph-lead" style={{ marginTop: 12 }}>
                Guidance for students and parents on payments, admit cards, accessibility and result revisions.
              </p>
              <a href="/help" className="ph-btn-outline" style={{ marginTop: 18 }} onClick={(e) => go(e, '/help')}>
                Open candidate help
                <ArrowRightIcon size={14} />
              </a>
            </div>

            <div className="ph-faq-list">
              {FAQS.map((item) => (
                <details key={item.q} className="ph-faq-item">
                  <summary className="ph-faq-q">
                    <span>{item.q}</span>
                    <ChevronDownIcon size={17} className="ph-faq-chev" />
                  </summary>
                  <p className="ph-faq-a">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="ph-footer">
        <div className="ph-wrap ph-footer-grid ph-footer-grid--4">
          <div className="ph-footer-brand">
            <a href="/" className="ph-brand" onClick={(e) => go(e, '/')}>
              <BrandCrest />
              <span className="ph-brand-name">{PORTAL_NAME}</span>
            </a>
            <p className="ph-footer-desc">
              {BOARD_NAME}. Fictional recruitment board, examination schedule and simulated gateways built for verification.
            </p>
          </div>

          <div className="ph-footer-col">
            <h3>Exam information</h3>
            <a href="#exam-overview" onClick={() => setMobileMenuOpen(false)}>Exam dates and overview</a>
            <a href="/notification" onClick={(e) => go(e, '/notification')}>Notification and eligibility</a>
            <a href={applyTarget} onClick={(e) => go(e, applyTarget)}>
              {hasExistingApplication ? 'Resume application' : 'Apply for this exam'}
            </a>
          </div>

          <div className="ph-footer-col">
            <h3>Candidate services</h3>
            <a href={isAuthenticated ? '/portal/apply' : `/signin?next=${encodeURIComponent('/portal/apply')}`} onClick={(e) => go(e, isAuthenticated ? '/portal/apply' : `/signin?next=${encodeURIComponent('/portal/apply')}`)}>Track application</a>
            <a href={isAuthenticated ? '/portal/card' : `/signin?next=${encodeURIComponent('/portal/card')}`} onClick={(e) => go(e, isAuthenticated ? '/portal/card' : `/signin?next=${encodeURIComponent('/portal/card')}`)}>Download admit card</a>
            <a href={isAuthenticated ? '/portal/result' : `/signin?next=${encodeURIComponent('/portal/result')}`} onClick={(e) => go(e, isAuthenticated ? '/portal/result' : `/signin?next=${encodeURIComponent('/portal/result')}`)}>Check result</a>
            <a href="/verify" onClick={(e) => go(e, '/verify')}>Verify an admit card</a>
          </div>

          <div className="ph-footer-col">
            <h3>Help</h3>
            <a href="/help" onClick={(e) => go(e, '/help')}>Application checklist</a>
            <a href="/help#accessibility" onClick={(e) => go(e, '/help#accessibility')}>Accessibility guidance</a>
            <a href="/help#privacy" onClick={(e) => go(e, '/help#privacy')}>Privacy notice</a>
            <a href="/technical-demo" className="ph-footer-discreet" onClick={(e) => go(e, '/technical-demo')}>Technical demo</a>
          </div>
        </div>
        <div className="ph-wrap ph-footer-bottom">
          <span>{PORTAL_NAME}, {BOARD_NAME} (Fictional board and exam; local simulated gateways).</span>
        </div>
      </footer>
    </div>
  );
}

import { CandidateAnalysis, FollowUpEmail, FollowUpSequence } from '../../src/types';

/**
 * Generates an automated 4-stage recruiter & founder follow-up drip sequence
 */
export function generateFollowUpSequence(
  candidate: CandidateAnalysis,
  jobTitle: string,
  companyName: string,
  targetPlatform: string = 'linkedin'
): FollowUpSequence {
  const candidateName = candidate.fullName || 'Candidate';
  const starRepo = candidate.githubMetrics?.featuredRepos?.[0]?.repoName || candidate.portfolioDetails?.projects?.[0]?.name || '';
  const observedSkills = [...new Set([
    ...(candidate.githubMetrics?.topLanguages || []),
    ...(candidate.skillsMatrix || []).flatMap((category) => category.skills || []),
  ])];
  const starTech = observedSkills[0] || '';
  const evidenceSummary = starTech
    ? `Retrieved profile signals include ${starTech}.`
    : '[CANDIDATE INPUT REQUIRED: add one relevant skill or project supported by your experience]';
  const projectMention = starRepo
    ? `A public project listed in my profile is ${starRepo}. Please review it in context rather than assuming professional experience from the listing alone.`
    : '[CANDIDATE INPUT REQUIRED: add a relevant project or remove this sentence]';
  const projectLink = candidate.githubMetrics?.username
    ? `\nGitHub: https://github.com/${candidate.githubMetrics.username}`
    : candidate.portfolioDetails?.url
    ? `\nPortfolio: ${candidate.portfolioDetails.url}`
    : '';

  const emails: FollowUpEmail[] = [
    {
      stage: 'day0_intro',
      dayOffset: 0,
      label: 'Day 0: Initial Application / Outreach Note',
      recommendedWait: 'Use after you have actually submitted the application',
      subject: `Application for ${jobTitle} -- ${candidateName}`,
      body: `Hi Team at ${companyName},

I am following up on my application for the ${jobTitle} opening. ${evidenceSummary}

${projectMention}

I would welcome the opportunity to provide more detail about my background and discuss the role.

Best regards,
${candidateName}${projectLink}`,
      callToAction: 'Use only after applying; confirm application status and request a screening conversation if appropriate.',
      valueAddHook: 'Add one candidate-confirmed example relevant to the job description before sending.',
    },
    {
      stage: 'day4_polite_touchpoint',
      dayOffset: 4,
      label: 'Day 4: Polite Touchpoint',
      recommendedWait: 'Wait four business days after the initial application or outreach',
      subject: `Following up: ${jobTitle} application -- ${candidateName}`,
      body: `Hi Team,

I wanted to follow up on my application for the ${jobTitle} position at ${companyName}. ${evidenceSummary}

${'[CANDIDATE INPUT REQUIRED: add a specific, researched reason for your interest in this company, or remove this paragraph]'}

Thank you for your time and consideration.

Best regards,
${candidateName}`,
      callToAction: 'Send only if the application is still active and the timing is appropriate.',
      valueAddHook: 'Include a specific company detail only after personally verifying it.',
    },
    {
      stage: 'day8_value_add',
      dayOffset: 8,
      label: 'Day 8: Optional Evidence Follow-up',
      recommendedWait: 'Wait eight business days; send only if you have a relevant artifact to share',
      subject: `Optional follow-up for ${companyName}: ${jobTitle}`,
      body: `Hi ${companyName} Recruiting Team,

I wanted to share an additional item that may be relevant to the ${jobTitle} role.

${'[CANDIDATE INPUT REQUIRED: add a link to a real technical artifact you created and explain your personal contribution. Do not send this message without an actual artifact.]'}

Best regards,
${candidateName}`,
      callToAction: 'Do not send unless a real, relevant artifact is available and candidate-owned.',
      valueAddHook: 'Share only a genuine artifact with clear ownership and context.',
    },
    {
      stage: 'day14_soft_breakup',
      dayOffset: 14,
      label: 'Day 14: Closing the Loop',
      recommendedWait: 'Wait fourteen days after the initial application, unless the employer gave another timeline',
      subject: `Closing the loop: ${jobTitle} at ${companyName}`,
      body: `Hi Team,

I wanted to close the loop on my application for the ${jobTitle} position. If the role is no longer active or my application is not moving forward, I understand.

Thank you for considering my application. I would be glad to reconnect if a suitable opportunity arises.

Best regards,
${candidateName}`,
      callToAction: 'Use as a polite closing note only if no response has arrived and no later timeline was provided.',
      valueAddHook: 'Keep the closing factual, respectful, and low pressure.',
    },
  ];

  return {
    jobTitle,
    companyName,
    emails,
    calendarReminderSummary: `Follow-up cadence for ${jobTitle} at ${companyName}`,
  };
}

/**
 * Generates an .ICS file format string for calendar import
 */
export function generateIcsCalendarFile(
  sequence: FollowUpSequence,
  applicationDate: Date = new Date()
): string {
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  const formatIcsDate = (d: Date) => {
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
  };

  let icsEvents = '';

  sequence.emails.forEach((email, idx) => {
    const eventDate = new Date(applicationDate.getTime() + email.dayOffset * 24 * 60 * 60 * 1000);
    // Set at 10:00 AM
    eventDate.setHours(10, 0, 0, 0);
    const endDate = new Date(eventDate.getTime() + 30 * 60 * 1000);

    const uid = `followup-${idx}-${Date.now()}@omniapply.ai`;
    const summary = `OmniApply Follow-up: ${sequence.companyName} (${email.label})`;
    const description = `Follow-up Subject: ${email.subject}\\n\\nRecommendation: ${email.callToAction}\\n\\nTemplate Body:\\n${email.body.replace(/\n/g, '\\n')}`;

    icsEvents += `
BEGIN:VEVENT
UID:${uid}
DTSTAMP:${formatIcsDate(new Date())}
DTSTART:${formatIcsDate(eventDate)}
DTEND:${formatIcsDate(endDate)}
SUMMARY:${summary}
DESCRIPTION:${description}
STATUS:CONFIRMED
BEGIN:VALARM
TRIGGER:-PT15M
ACTION:DISPLAY
DESCRIPTION:Follow-up Reminder
END:VALARM
END:VEVENT`;
  });

  return `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//OmniApply AI//Recruiter Follow-up Sequencer//EN
CALSCALE:GREGORIAN
METHOD:PUBLISH
X-WR-CALNAME:${sequence.companyName} Application Follow-ups${icsEvents}
END:VCALENDAR`;
}

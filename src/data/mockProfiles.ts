import { SampleJobPreset } from '../types';

export type { SampleJobPreset };

/**
 * Clearly labelled illustrative job templates. These are not live job postings,
 * do not represent real employers, and contain no market salary claims.
 */
export const SAMPLE_JOB_PRESETS: SampleJobPreset[] = [
  {
    id: 'example-backend-role',
    title: 'Backend Engineer (Example Role)',
    company: 'Example Company',
    platform: 'general',
    salary: 'Not provided',
    description: `[DEMO ONLY — NOT A LIVE JOB POSTING]

Role: Backend Engineer
Company: Example Company

Example responsibilities:
- Build and maintain backend APIs.
- Work with relational databases and service integrations.
- Add automated tests and operational documentation.

Replace this entire description with the actual employer job posting before generating an application.`,
  },
  {
    id: 'example-ai-role',
    title: 'AI Application Engineer (Example Role)',
    company: 'Example Company',
    platform: 'general',
    salary: 'Not provided',
    description: `[DEMO ONLY — NOT A LIVE JOB POSTING]

Role: AI Application Engineer
Company: Example Company

Example responsibilities:
- Integrate model APIs into application workflows.
- Build reliable user-facing features.
- Evaluate output quality and handle errors.

Replace this entire description with the actual employer job posting before generating an application.`,
  },
  {
    id: 'example-platform-role',
    title: 'Platform Engineer (Example Role)',
    company: 'Example Company',
    platform: 'general',
    salary: 'Not provided',
    description: `[DEMO ONLY — NOT A LIVE JOB POSTING]

Role: Platform Engineer
Company: Example Company

Example responsibilities:
- Improve deployment and observability workflows.
- Maintain reliable service integrations.
- Document operational procedures and incident handling.

Replace this entire description with the actual employer job posting before generating an application.`,
  },
];

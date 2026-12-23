/** Site-wide links and URLs shared by the navbar, footer, FAQ and CTA. */

export const site = {
  name: 'Sedena',
  description: 'Sedena fixes tonight’s bug, then every place with the same bug.',
  siteUrl: 'https://sedena.vercel.app',
  ogImageUrl: 'https://sedena.vercel.app/og.jpg',
  repoUrl: 'https://github.com/Iamritupatil/Sedena',
  issuesUrl: 'https://github.com/Iamritupatil/Sedena/issues',
  newIssueUrl: 'https://github.com/Iamritupatil/Sedena/issues/new',
  hackathonUrl: 'https://www.wemakedevs.org/hackathons/nightshift',
  demoVideoUrl: 'https://youtu.be/hershqrEhck',
  runLogUrl: 'https://github.com/Iamritupatil/Sedena/tree/main/runs',
  sonarProjectUrl: 'https://sonarcloud.io/project/overview?id=Iamritupatil_Sedena',
  selfFixPrUrl: 'https://github.com/Iamritupatil/Sedena/pull/23',
  selfFixLogUrl: 'https://github.com/Iamritupatil/Sedena/tree/main/runs/self-fix',
  runSummary: '2,328 crashes became 4 incidents and 10 pull requests, for $1.40.',
  demoNote:
    'This run used our demo shop, with bugs planted on purpose and simulated traffic. The investigations and fixes were not scripted.',
  nightShiftPath: '/night-shift',
  reportPath: '/demo/report.html',
  courtPath: '/demo/court.html',
} as const;

export interface NavLink {
  label: string;
  href: string;
}

/** Center links in the navbar and the links in the mobile drawer. */
export const mainNav: NavLink[] = [
  { label: 'About', href: '/about' },
  { label: 'Nights', href: '/case-studies' },
  { label: 'Agents', href: '/service' },
  { label: 'Acta Diurna', href: site.reportPath },
  { label: 'Courtroom', href: site.courtPath },
];

/** The "Pages" column in the footer. */
export const footerPages: NavLink[] = [
  { label: 'Home', href: '/' },
  { label: 'Agents', href: '/service' },
  { label: 'Nights', href: '/case-studies' },
  { label: 'About', href: '/about' },
  { label: 'Night Shift', href: site.nightShiftPath },
  { label: 'Acta Diurna Report', href: site.reportPath },
  { label: 'Courtroom', href: site.courtPath },
];

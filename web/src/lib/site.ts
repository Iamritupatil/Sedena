/** Site-wide links and URLs shared by the navbar, footer, FAQ and CTA. */

export const site = {
  name: 'Sedena',
  description: 'Sedena fixes tonight’s bug, then every place with the same bug.',
  repoUrl: 'https://github.com/Iamritupatil/Sedena',
  issuesUrl: 'https://github.com/Iamritupatil/Sedena/issues',
  newIssueUrl: 'https://github.com/Iamritupatil/Sedena/issues/new',
  hackathonUrl: 'https://www.wemakedevs.org/hackathons/nightshift',
  nightShiftPath: '/night-shift',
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
];

/** The "Pages" column in the footer. */
export const footerPages: NavLink[] = [
  { label: 'Home', href: '/' },
  { label: 'Agents', href: '/service' },
  { label: 'Nights', href: '/case-studies' },
  { label: 'About', href: '/about' },
  { label: 'Night Shift', href: site.nightShiftPath },
];

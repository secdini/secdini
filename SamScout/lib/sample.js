// Built-in sample data for running without a SAM.gov API key. Records are
// shaped like real SAM.gov responses and pass through the same normalisers, but
// every one is invented: notice IDs start with DEMO- and UEIs with DEMO.

import { addDays, isoDate, normalizeEntity, normalizeOpportunity } from './sam.js';

const OPPS = [
  {
    title: 'Cloud Hosting and Managed Services for Case Management System',
    sol: 'DEMO-24-R-0101', path: 'HOMELAND SECURITY, DEPARTMENT OF.US CITIZENSHIP AND IMMIGRATION SERVICES.DEMO CONTRACTING OFFICE',
    type: 'Solicitation', code: 'o', setAside: ['SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
    naics: '541512', psc: 'DA01', posted: -3, due: 21, city: 'Washington', state: 'DC', zip: '20529',
    desc: '<p>The Government seeks a contractor to provide cloud hosting, operations and maintenance for a case management platform.</p><ul><li>FedRAMP Moderate authorization required</li><li>24x7 operations support</li><li>Base year plus four option years</li></ul>',
  },
  {
    title: 'Janitorial Services – Regional Field Office',
    sol: 'DEMO-24-Q-0207', path: 'GENERAL SERVICES ADMINISTRATION.PUBLIC BUILDINGS SERVICE.DEMO REGION 7 ACQUISITION',
    type: 'Combined Synopsis/Solicitation', code: 'k', setAside: ['WOSB', "Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)"],
    naics: '561720', psc: 'S201', posted: -6, due: 9, city: 'Fort Worth', state: 'TX', zip: '76102',
    desc: '<p>Daily custodial services for approximately 48,000 sq ft of office space. Site visit scheduled; see attachments.</p>',
  },
  {
    title: 'Sources Sought: Unmanned Aerial System Maintenance and Training',
    sol: 'DEMO-24-SS-0033', path: 'DEPT OF DEFENSE.DEPT OF THE ARMY.DEMO ACC-REDSTONE',
    type: 'Sources Sought', code: 'r', setAside: null,
    naics: '488190', psc: 'J016', posted: -1, due: 14, city: 'Huntsville', state: 'AL', zip: '35898',
    desc: '<p>This is a Sources Sought notice for market research only. No solicitation is available. Respondents should submit a capability statement of no more than 10 pages.</p>',
  },
  {
    title: 'Medical Equipment Preventive Maintenance – VA Medical Center',
    sol: 'DEMO-36C24-Q-0412', path: 'VETERANS AFFAIRS, DEPARTMENT OF.VETERANS AFFAIRS, DEPARTMENT OF.DEMO NETWORK CONTRACTING OFFICE 20',
    type: 'Solicitation', code: 'o', setAside: ['SDVOSBC', 'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)'],
    naics: '811210', psc: 'J065', posted: -10, due: 2, city: 'Portland', state: 'OR', zip: '97239',
    desc: '<p>Preventive maintenance and repair of biomedical equipment. Offerors must be verified SDVOSBs in SBA VetCert at time of offer.</p>',
  },
  {
    title: 'Data Analytics Platform Modernization',
    sol: 'DEMO-HHS-24-0558', path: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF.CENTERS FOR DISEASE CONTROL AND PREVENTION.DEMO OFFICE OF ACQUISITION SERVICES',
    type: 'Presolicitation', code: 'p', setAside: ['8A', '8(a) Set-Aside (FAR 19.8)'],
    naics: '541511', psc: 'DA10', posted: -2, due: 35, city: 'Atlanta', state: 'GA', zip: '30329',
    desc: '<p>Notice of intent to issue an RFP for modernization of a public health data analytics platform. Anticipated release in 30 days.</p>',
  },
  {
    title: 'Road Resurfacing – National Wildlife Refuge',
    sol: 'DEMO-140F-24-B-0019', path: 'INTERIOR, DEPARTMENT OF THE.US FISH AND WILDLIFE SERVICE.DEMO FWS JAO',
    type: 'Solicitation', code: 'o', setAside: ['HZC', 'Historically Underutilized Business (HUBZone) Set-Aside (FAR 19.13)'],
    naics: '237310', psc: 'Z2LB', posted: -14, due: 5, city: 'Okeechobee', state: 'FL', zip: '34972',
    desc: '<p>Mill and overlay approximately 4.2 miles of refuge road. Bid bond required. Davis-Bacon wage determination applies.</p>',
  },
  {
    title: 'Award: Cybersecurity Assessment Support Services',
    sol: 'DEMO-24-C-0077', path: 'ENERGY, DEPARTMENT OF.ENERGY, DEPARTMENT OF.DEMO HEADQUARTERS PROCUREMENT SERVICES',
    type: 'Award Notice', code: 'a', setAside: ['SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
    naics: '541519', psc: 'DJ01', posted: -8, due: null, city: 'Germantown', state: 'MD', zip: '20874',
    award: { amount: '4875000.00', awardee: 'Demo Secure Systems LLC', daysAgo: 9 },
    desc: '<p>Award of a firm-fixed-price contract for cybersecurity assessment and authorization support.</p>',
  },
  {
    title: 'Special Notice: Industry Day for Next-Generation Logistics Support',
    sol: 'DEMO-N00024-24-SN-01', path: 'DEPT OF DEFENSE.DEPT OF THE NAVY.DEMO NAVSEA HQ',
    type: 'Special Notice', code: 's', setAside: null,
    naics: '541614', psc: 'R706', posted: -4, due: 18, city: 'Washington Navy Yard', state: 'DC', zip: '20376',
    desc: '<p>The Navy will host a virtual industry day. Registration is required by the response date. One-on-one sessions are available on request.</p>',
  },
  {
    title: 'Laboratory Freezers, Ultra-Low Temperature (Brand Name or Equal)',
    sol: 'DEMO-NIH-24-Q-1180', path: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF.NATIONAL INSTITUTES OF HEALTH.DEMO NIH OLAO',
    type: 'Combined Synopsis/Solicitation', code: 'k', setAside: ['SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
    naics: '333415', psc: '6640', posted: -5, due: 7, city: 'Bethesda', state: 'MD', zip: '20892',
    desc: '<p>Purchase of four -80°C upright freezers with installation and a two-year warranty. Quotes due by the response date.</p>',
  },
  {
    title: 'Grounds Maintenance – Border Patrol Station',
    sol: 'DEMO-70B03C24Q0091', path: 'HOMELAND SECURITY, DEPARTMENT OF.US CUSTOMS AND BORDER PROTECTION.DEMO PROCUREMENT DIRECTORATE',
    type: 'Solicitation', code: 'o', setAside: ['EDWOSB', 'Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)'],
    naics: '561730', psc: 'S208', posted: -20, due: -3, city: 'Yuma', state: 'AZ', zip: '85365',
    desc: '<p>Landscaping and grounds maintenance. This notice is shown to illustrate a closed response date.</p>',
  },
];

function stamp(d) {
  // SAM.gov style: 2024-05-01T17:00:00-04:00. We use a fixed Eastern offset.
  return `${isoDate(d)}T17:00:00-05:00`;
}

export function sampleOpportunities(now = new Date()) {
  return OPPS.map((o, i) => {
    const id = `DEMO-${String(i + 1).padStart(4, '0')}`;
    return normalizeOpportunity({
      noticeId: id,
      title: o.title,
      solicitationNumber: o.sol,
      fullParentPathName: o.path,
      postedDate: isoDate(addDays(now, o.posted)),
      type: o.type,
      baseType: o.type,
      typeOfSetAside: o.setAside?.[0] ?? null,
      typeOfSetAsideDescription: o.setAside?.[1] ?? null,
      responseDeadLine: o.due == null ? null : stamp(addDays(now, o.due)),
      naicsCode: o.naics,
      classificationCode: o.psc,
      active: 'Yes',
      award: o.award
        ? { amount: o.award.amount, date: isoDate(addDays(now, -o.award.daysAgo)), awardee: { name: o.award.awardee } }
        : null,
      pointOfContact: [
        { type: 'primary', fullName: 'Demo Contracting Officer', email: 'co@example.gov', phone: '555-0100' },
      ],
      description: o.desc,
      placeOfPerformance: { city: { name: o.city }, state: { code: o.state }, zip: o.zip, country: { code: 'USA' } },
      uiLink: null,
    });
  });
}

const TYPE_CODE_OF = Object.fromEntries(OPPS.map((o) => [o.type, o.code]));

/** Apply a parsed opportunity query to the sample set, mirroring SAM.gov's filters. */
export function searchSampleOpportunities(q, now = new Date()) {
  const kw = q.keywords.toLowerCase();
  const agency = q.agency.toLowerCase();
  const all = sampleOpportunities(now).filter((o) => {
    if (o.postedDate < q.postedFrom || o.postedDate > q.postedTo) return false;
    if (kw && !o.title.toLowerCase().includes(kw)) return false;
    if (q.naics && !(o.naics || '').startsWith(q.naics)) return false;
    if (q.setAside && o.setAsideCode !== q.setAside) return false;
    if (q.type && TYPE_CODE_OF[o.type] !== q.type) return false;
    if (q.state && o.placeOfPerformance.state !== q.state) return false;
    if (agency && ![o.department, o.subTier, o.office].some((s) => (s || '').toLowerCase().includes(agency))) return false;
    if (q.solnum && !(o.solicitationNumber || '').toLowerCase().includes(q.solnum.toLowerCase())) return false;
    if (q.openOnly && o.responseDeadline && o.responseDeadline.slice(0, 10) < q.today) return false;
    return true;
  });
  return {
    total: all.length,
    limit: q.limit,
    offset: q.offset,
    results: all.slice(q.offset, q.offset + q.limit),
  };
}

export function sampleDescription(id, now = new Date()) {
  const idx = sampleOpportunities(now).findIndex((o) => o.id === id);
  return idx === -1 ? null : OPPS[idx].desc;
}

const ENTITIES = [
  {
    uei: 'DEMOAB12CD34', cage: 'D3M01', name: 'Demo Secure Systems LLC', status: 'Active', exp: 210,
    city: 'Reston', state: 'VA', zip: '20190', types: ['Limited Liability Company', 'Woman Owned Business', 'For Profit Organization'],
    naics: [['541519', 'Other Computer Related Services', 'Y'], ['541512', 'Computer Systems Design Services', 'Y']],
  },
  {
    uei: 'DEMOEF56GH78', cage: 'D3M02', name: 'Demo Facility Services Inc', status: 'Active', exp: 18,
    city: 'Arlington', state: 'TX', zip: '76011', types: ['Corporate Entity, Not Tax Exempt', 'Service Disabled Veteran Owned Business'],
    naics: [['561720', 'Janitorial Services', 'Y'], ['561730', 'Landscaping Services', 'Y']],
  },
  {
    uei: 'DEMOJK90LM12', cage: 'D3M03', name: 'Demo Heavy Civil Partners', status: 'Inactive', exp: -40, excluded: true,
    city: 'Tampa', state: 'FL', zip: '33602', types: ['Partnership or Limited Liability Partnership'],
    naics: [['237310', 'Highway, Street, and Bridge Construction', 'N']],
  },
];

export function sampleEntities(now = new Date()) {
  return ENTITIES.map((e) =>
    normalizeEntity({
      entityRegistration: {
        ueiSAM: e.uei,
        cageCode: e.cage,
        legalBusinessName: e.name,
        registrationStatus: e.status,
        purposeOfRegistrationDesc: 'All Awards',
        registrationDate: isoDate(addDays(now, e.exp - 365)),
        registrationExpirationDate: isoDate(addDays(now, e.exp)),
        exclusionStatusFlag: e.excluded ? 'Y' : 'N',
      },
      coreData: {
        physicalAddress: { addressLine1: '100 Example Way', city: e.city, stateOrProvinceCode: e.state, zipCode: e.zip, countryCode: 'USA' },
        businessTypes: { businessTypeList: e.types.map((t) => ({ businessTypeDesc: t })) },
      },
      assertions: {
        goodsAndServices: {
          primaryNaics: e.naics[0][0],
          naicsList: e.naics.map(([naicsCode, naicsDescription, sbaSmallBusiness]) => ({ naicsCode, naicsDescription, sbaSmallBusiness })),
        },
      },
    }),
  );
}

export function searchSampleEntities(q, now = new Date()) {
  const results = sampleEntities(now).filter((e) => {
    if (q.uei) return e.uei === q.uei;
    if (q.cage) return e.cage === q.cage;
    return e.name.toLowerCase().includes(q.name.toLowerCase());
  });
  return { total: results.length, results };
}

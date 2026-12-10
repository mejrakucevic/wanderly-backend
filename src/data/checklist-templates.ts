/**
 * Ready-made lists to start from. They can be combined (e.g. Essentials + Beach); items with
 * the same text are added once. Kept in code, so every user gets the same, reviewed lists.
 */
export type TemplateItem = { text: string; category: string; quantity?: number };
export type ChecklistTemplate = { id: string; title: string; kind: 'packing' | 'todo'; description: string; items: TemplateItem[] };

const item = (category: string) => (text: string, quantity?: number): TemplateItem => ({ text, category, ...(quantity ? { quantity } : {}) });
const documents = item('Documents');
const clothes = item('Clothes');
const toiletries = item('Toiletries');
const electronics = item('Electronics');
const health = item('Health');
const gear = item('Gear');
const other = item('Other');
const todo = item('To do');

export const CHECKLIST_TEMPLATES: ChecklistTemplate[] = [
  {
    id: 'essentials', title: 'Essentials', kind: 'packing', description: 'What every trip needs.',
    items: [
      documents('Passport or ID card'), documents('Travel insurance details'), documents('Bank cards and some cash'), documents('Tickets and booking confirmations'),
      electronics('Phone and charger'), electronics('Power bank'), electronics('Travel adapter'), electronics('Headphones'),
      toiletries('Toothbrush and toothpaste'), toiletries('Deodorant'), toiletries('Shampoo'),
      health('Regular medicines'), health('Painkillers'), health('Plasters'),
      clothes('Underwear', 5), clothes('Socks', 5), clothes('T-shirts', 4), clothes('Trousers or shorts', 2), clothes('Pyjamas'), clothes('Comfortable shoes'),
      other('Reusable water bottle'), other('House keys'),
    ],
  },
  {
    id: 'beach', title: 'Beach', kind: 'packing', description: 'Sun, sea and sand.',
    items: [
      clothes('Swimsuit', 2), clothes('Flip-flops'), clothes('Sun hat'), clothes('Light dress or shirt'),
      toiletries('Sunscreen'), toiletries('After-sun lotion'), health('Insect repellent'),
      gear('Beach towel'), gear('Sunglasses'), gear('Beach bag'), gear('Snorkel and mask'), electronics('Waterproof phone pouch'),
    ],
  },
  {
    id: 'city', title: 'City break', kind: 'packing', description: 'Museums, cafés and long walks.',
    items: [
      clothes('Comfortable walking shoes'), clothes('Light jacket'), clothes('Something nice for dinner'),
      gear('Small day backpack'), gear('Umbrella'), documents('Museum or city pass'), electronics('Offline maps downloaded'),
    ],
  },
  {
    id: 'winter', title: 'Winter and ski', kind: 'packing', description: 'Cold days on the mountain.',
    items: [
      clothes('Warm jacket'), clothes('Thermal underwear', 2), clothes('Wool socks', 4), clothes('Fleece or sweater', 2), clothes('Hat, scarf and gloves'), clothes('Snow boots'),
      gear('Ski goggles'), gear('Ski pants'), toiletries('Lip balm'), toiletries('Sunscreen'), documents('Ski pass'),
    ],
  },
  {
    id: 'hiking', title: 'Hiking and camping', kind: 'packing', description: 'Trails, tents and campfires.',
    items: [
      clothes('Hiking boots'), clothes('Rain jacket'), clothes('Quick-dry clothes', 2), gear('Backpack'), gear('Tent'), gear('Sleeping bag'), gear('Sleeping mat'),
      gear('Head torch'), gear('Pocket knife'), gear('Water filter or tablets'), health('First aid kit'), health('Insect repellent'), other('Snacks and energy bars'),
    ],
  },
  {
    id: 'business', title: 'Business trip', kind: 'packing', description: 'Meetings and conferences.',
    items: [
      clothes('Suit or smart outfit'), clothes('Formal shoes'), clothes('Shirts', 3), electronics('Laptop and charger'), electronics('Presentation on a USB stick'),
      documents('Business cards'), documents('Meeting agenda'),
    ],
  },
  {
    id: 'before-you-go', title: 'Before you go', kind: 'todo', description: 'Things to sort out before leaving.',
    items: [
      todo('Check that your passport is valid for 6 more months'), todo('Check visa and entry rules'), todo('Buy travel insurance'), todo('Tell your bank you are travelling'),
      todo('Book airport transfer'), todo('Check in online'), todo('Download offline maps'), todo('Exchange some money'), todo('Arrange pet or plant care'),
      todo('Empty the fridge and take out the rubbish'), todo('Switch off appliances and lock windows'),
    ],
  },
];

export const templateById = (id: string) => CHECKLIST_TEMPLATES.find((template) => template.id === id);

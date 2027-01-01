import { describe, expect, it } from 'vitest';
import { findValue, placeLink } from '../src/chat/values.ts';

const v = (text: string, name: string, units: string[], title = 'MG996R Servo') =>
  findValue(title, text, { name, units });

const SHOP = `# MG996R Metal Gear Servo

€8,95 incl. VAT

The MG996R is a strong servo. Its stall torque is 9.4 kg·cm at 4.8 V and 11 kg·cm at 6 V.

## Specifications

| Weight | 55 g |
| Dimension | 40.7 x 19.7 x 42.9 mm |
| Operating speed | 0.17 s/60° (4.8 V), 0.14 s/60° (6 V) |
| Gear type | Metal |
| Operating voltage | 4.8 V – 7.2 V |
| Stall current | 2.5 A |
`;

describe('values out of a page', () => {
  it('are taken with their unit, the nearest to the name', () => {
    expect(v(SHOP, 'stall torque', ['kg·cm', 'Nm'])).toMatchObject({
      value: '9.4 kg·cm',
      also: ['11 kg·cm'],
    });
    expect(v(SHOP, 'weight', ['g', 'kg'])?.value).toBe('55 g');
    expect(v(SHOP, 'operating voltage', ['V'])?.value).toBe('4.8 V – 7.2 V');
    expect(v(SHOP, 'stall current', ['A', 'mA'])?.value).toBe('2.5 A');
    expect(v(SHOP, 'price', ['EUR'])?.value).toBe('€8,95');
    expect(v(SHOP, 'gear type', [])?.value).toBe('Metal');
  });
  it('are left empty when the page does not say them', () => {
    expect(v(SHOP, 'bearing life', ['h'])).toBeNull();
    expect(v(SHOP, 'weight', ['lb'])).toBeNull();
    expect(v('# Shipping\n\nWe ship parcels up to 30 kg.', 'weight', ['g'])).toBeNull();
  });
  it('are found however a unit is written', () => {
    for (const s of ['9.4 kgf·cm', '9.4kgf.cm', '9.4 kgf-cm', '9.4 kgf cm'])
      expect(v(`Stall torque: ${s} (4.8 V)`, 'stall torque', ['kgf·cm'])?.value).toBe(s);
    expect(v('Price: 1.299,00 EUR', 'price', ['€'])?.value).toBe('1.299,00 EUR');
  });
  it('are whole, with their tolerance and both of two', () => {
    expect(v('Weight 63 ± 1g', 'weight', ['g'])?.value).toBe('63 ± 1g');
    expect(v('Weight: 9±1g', 'weight', ['g'])?.value).toBe('9±1g');
    expect(v('Torque: 69.56/83.47 oz-in. (4.8/6.0V)', 'torque', ['oz-in'])?.value).toBe(
      '69.56/83.47 oz-in',
    );
    const two = '| Torque Density | 2.37 oz-in/g |\n| Torque | 6.0V 152.76 oz-in 11.00 kg-cm |';
    expect(v(two, 'stall torque', ['oz-in'])?.value).toBe('152.76 oz-in');
  });
  it('of what only machines are told stand where the page shows the same', () => {
    const page = (shown: string) =>
      `## Product data\n\n| Price | 4.99 USD |\n\n# Servo\n\n${shown}`;
    expect(v(page('Buy now for $4.99 only, and we ship it'), 'price', ['$'])).toMatchObject({
      value: '4.99 USD',
      find: 'Buy now for $4.99 only, and we ship it',
    });
    expect(v(page('Out of stock'), 'price', ['$'])).toMatchObject({ value: '4.99 USD', find: '' });
    expect(placeLink('https://x.example/a', { find: '', value: '1' })).toBe('https://x.example/a');
  });
  it('do not take the same number of something else for their place', () => {
    const page = '## Product data\n\n| weight | 55 g |\n\n# Servo\n\n| Temperature | 0–55 °C |';
    expect(v(page, 'weight', ['g'])).toMatchObject({ value: '55 g', find: '' });
  });
  it('lead to their place', () => {
    const f = v(SHOP, 'stall current', ['A']);
    expect(f && placeLink('https://shop.example/x#top', f)).toBe(
      'https://shop.example/x#:~:text=Stall%20current,2.5%20A',
    );
    expect(placeLink('https://x.example/d.pdf', { find: 'x', value: '1', page: 7 })).toBe(
      'https://x.example/d.pdf#page=7',
    );
  });
});

describe('a value under another name', () => {
  it('counts when it was given as one, and is marked when only half of the name stands there', () => {
    const german = '| Stillstandsmoment | 11 kg·cm |';
    expect(findValue('', german, { name: 'stall torque', units: ['kg·cm'] })).toBeNull();
    expect(
      findValue('', german, {
        name: 'stall torque',
        also: ['Stillstandsmoment'],
        units: ['kg·cm'],
      }),
    ).toMatchObject({ value: '11 kg·cm' });
    expect(v('| Rated torque | 3 kg·cm |', 'stall torque', ['kg·cm'])).toMatchObject({
      unsure: true,
    });
    expect(v(SHOP, 'stall torque', ['kg·cm'])?.unsure).toBeUndefined();
  });
});

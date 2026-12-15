import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  blinkTierFromRate,
  buildPhysicalLeds,
  detectChassisForm,
  isNightModeActive,
  parseLedStatusSnapshot,
  resolveLedCapability,
  scaleNightBrightness,
} from '../src/lib/ledPhysics.ts';

test('blinkTierFromRate computes low/mid/high blink frequencies accurately', () => {
  assert.equal(blinkTierFromRate(50, 128, true), 'steady');
  assert.equal(blinkTierFromRate(128, 128, true), 'blink-low');
  assert.equal(blinkTierFromRate(512, 128, true), 'blink-mid');
  assert.equal(blinkTierFromRate(2048, 128, true), 'blink-high');
  assert.equal(blinkTierFromRate(5000, 128, false), 'steady');
});

test('detectChassisForm adapts to 2/4/6/8 bay and DXP480T Plus models', () => {
  assert.equal(detectChassisForm({ profile: 'dxp480t_plus' }, []).form, '480t');
  assert.equal(detectChassisForm({ profile: 'dxp2800', disk_count: 2 }, []).form, '2bay');
  assert.equal(detectChassisForm({ profile: 'dxp4800_pro', disk_count: 4 }, []).form, '4bay');
  assert.equal(detectChassisForm({ profile: 'dxp6800', disk_count: 6 }, []).form, '6bay');
  assert.equal(detectChassisForm({ profile: 'dxp8800', disk_count: 8 }, []).form, '8bay');
});

test('parseLedStatusSnapshot extracts RGB color, brightness, and blink state', () => {
  const parsed = parseLedStatusSnapshot(
    [
      'backend: cli',
      'power: on color=rgb(64,158,255) brightness=120',
      'disk1: blink 200ms color=rgb(0,255,0) brightness=160',
      'disk2: off',
    ].join('\n'),
  );
  assert.equal(parsed.power.on, true);
  assert.equal(parsed.power.color, '#409eff');
  assert.equal(parsed.disk1.effect, 'blink-high');
  assert.equal(parsed.disk2.on, false);
});

test('buildPhysicalLeds maps active disk I/O to live blinking LEDs', () => {
  const built = buildPhysicalLeds({
    status: { daemon: 'running', mode: 'smart', network: 'connected', net_rx_kbps: 200, net_tx_kbps: 50 },
    mapping: [
      { device: '/dev/sda', led: 'disk1', state: 'active', read_kbps: 3000, write_kbps: 1000 },
      { device: '/dev/sdb', led: 'disk2', state: 'standby', read_kbps: 0, write_kbps: 0 },
    ],
    settings: {
      activity: { disk_blink: 'true', network_blink: 'true', disk_threshold_kbps: '128', network_threshold_kbps: '32' },
    },
    hardware: { profile: 'dxp4800_pro', disk_count: 4, netdev_count: 1 },
  });
  assert.equal(built.disks.length, 4);
  assert.equal(built.disks[0].effect, 'blink-high');
  assert.equal(built.disks[1].effect, 'steady');
  assert.equal(built.disks[2].on, false);
  assert.equal(built.network?.effect, 'blink-mid');
});

test('night mode scales brightness across forced on and overnight schedule windows', () => {
  assert.equal(scaleNightBrightness(160, true, 25), 40);
  assert.equal(scaleNightBrightness(2, true, 10), 1);
  assert.equal(scaleNightBrightness(0, true, 25), 0);

  const forced = isNightModeActive({ night: { mode: 'on', brightness_percent: '20' } });
  assert.equal(forced.active, true);
  assert.equal(forced.percent, 20);

  const schedLate = isNightModeActive(
    { night: { mode: 'schedule', start: '22:00', end: '07:00', brightness_percent: '30' } },
    null,
    new Date(2026, 11, 9, 23, 15),
  );
  assert.equal(schedLate.active, true);

  const schedEarly = isNightModeActive(
    { night: { mode: 'schedule', start: '22:00', end: '07:00', brightness_percent: '30' } },
    null,
    new Date(2026, 11, 9, 3, 30),
  );
  assert.equal(schedEarly.active, true);

  const schedDay = isNightModeActive(
    { night: { mode: 'schedule', start: '22:00', end: '07:00', brightness_percent: '30' } },
    null,
    new Date(2026, 11, 9, 14, 0),
  );
  assert.equal(schedDay.active, false);

  const dimmed = buildPhysicalLeds({
    status: { daemon: 'running', mode: 'smart', network: 'connected' },
    mapping: [{ device: '/dev/sda', led: 'disk1', state: 'active', read_kbps: 0, write_kbps: 0 }],
    settings: {
      disk_brightness: { active: '160' },
      night: { mode: 'on', brightness_percent: '25' },
    },
    hardware: { profile: 'dxp4800_pro', disk_count: 4, netdev_count: 1 },
  });
  assert.equal(dimmed.nightActive, true);
  assert.equal(dimmed.disks[0].brightness, 40);
});

test('resolveLedCapability scopes smart/on/off and night dimming by model and backend', () => {
  const standard = resolveLedCapability({
    profile: 'dxp4800_plus',
    disk_count: 4,
    netdev_count: 1,
    backend_active: 'cli',
  });
  assert.equal(standard.available, true);
  assert.equal(standard.supportsThreeModes, true);
  assert.equal(standard.supportsCustomRgb, true);
  assert.equal(standard.supportsBrightness, true);
  assert.equal(standard.colorCapability, 'rgb');
  assert.equal(standard.supportsNightDimming, true);
  assert.equal(standard.supportsActivityPage, true);

  const dh2600 = resolveLedCapability({
    profile: 'dh2600',
    disk_count: 2,
    netdev_count: 0,
    backend_active: 'n76-direct',
  });
  assert.equal(dh2600.available, true);
  assert.equal(dh2600.supportsThreeModes, true);
  assert.equal(dh2600.supportsCustomRgb, false);
  assert.equal(dh2600.supportsBrightness, false);
  assert.equal(dh2600.supportsNightDimming, false);
  assert.equal(dh2600.colorCapability, 'dual-white-orange');
  assert.equal(dh2600.hasNetworkLed, false);
  assert.equal(dh2600.supportsActivityPage, true);

  const dh4300 = resolveLedCapability({
    profile: 'dh4300_plus',
    disk_count: 4,
    netdev_count: 1,
    backend_active: 'cli',
  });
  assert.equal(dh4300.available, true);
  assert.equal(dh4300.supportsCustomRgb, false);
  assert.equal(dh4300.colorCapability, 'dual-white-red');
  assert.equal(dh4300.supportsNightDimming, false);

  const dxp480t = resolveLedCapability({
    profile: 'dxp480t_plus',
    disk_count: 0,
    netdev_count: 0,
    backend_active: 'n76-direct',
  });
  assert.equal(dxp480t.available, true);
  assert.equal(dxp480t.power26, true);
  assert.equal(dxp480t.supportsThreeModes, false);
  assert.equal(dxp480t.supportsCustomRgb, false);
  assert.equal(dxp480t.colorCapability, 'dual-white-orange');
  assert.equal(dxp480t.supportsNightDimming, false);
  assert.equal(dxp480t.supportsActivityPage, false);

  const dxp480tVendor = resolveLedCapability({
    profile: 'dxp480t_plus',
    disk_count: 0,
    netdev_count: 0,
    backend_active: 'cli',
  });
  assert.equal(dxp480tVendor.colorCapability, 'fixed');

  const unavailable = resolveLedCapability({
    profile: 'dh2600',
    disk_count: 2,
    netdev_count: 0,
    backend_active: 'unavailable',
  });
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.colorCapability, 'none');
  assert.equal(unavailable.supportsCustomRgb, false);
  assert.equal(unavailable.supportsThreeModes, false);
  assert.equal(unavailable.supportsNightDimming, false);
  assert.equal(unavailable.supportsActivityPage, false);
});

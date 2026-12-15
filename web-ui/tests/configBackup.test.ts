import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildConfigBackup,
  mergeCustomLightingPresets,
  parseConfigImportText,
} from '../src/lib/configBackup.ts';

test('buildConfigBackup exports portable settings and strips hardware/BIOS/disk_map secrets', () => {
  const backup = buildConfigBackup({
    settings: {
      mode: { global: 'smart' },
      disk_colors: { active: '64 158 255', offline: 'off' },
      disk_brightness: { active: '148' },
      night: { mode: 'schedule', start: '22:30', end: '07:00', brightness_percent: '20' },
      activity: { disk_blink: 'true', disk_threshold_kbps: '256' },
      daemon: { disk_power_probe_interval: '120', hotplug_check_interval: '45' },
      hardware: { profile: 'dxp4800_plus', backend: 'cli' },
      bios: { write_risk_acknowledgement: 'v1:firmware-reversed:dxp4800_plus' },
      disk_map: { '/dev/sda': 'disk1' },
      behavior: { remap_on_hotplug: 'true', disk_map_mode: 'disk' },
    },
    hardware: { profile: 'dxp4800_plus', product_name: 'UGREEN DXP4800 Plus' },
    customPresets: [
      {
        id: 'c1',
        name: '深夜蓝',
        dots: ['#409eff', '#22d3ee', '#0064ff'],
        ini: { disk_colors: { active: '64 158 255' } },
      },
    ],
  });

  assert.equal(backup.schema, 'ugreen-toolbox-config');
  assert.equal(backup.version, 1);
  assert.equal(backup.settings.mode?.global, 'smart');
  assert.equal(backup.settings.night?.brightness_percent, '20');
  assert.equal(backup.settings.hardware, undefined);
  assert.equal(backup.settings.bios, undefined);
  assert.equal(backup.settings.disk_map, undefined);
  assert.equal(backup.settings.behavior?.disk_map_mode, undefined);
  assert.equal(backup.settings.behavior?.remap_on_hotplug, 'true');
  assert.equal(backup.custom_lighting_presets?.length, 1);

  const imported = parseConfigImportText(JSON.stringify(backup));
  assert.equal(imported.format, 'json');
  assert.equal(imported.sourceProfile, 'dxp4800_plus');
  assert.equal(imported.ignoredCount, 0);
  assert.ok(imported.lines.includes('mode.global=smart'));
  assert.ok(imported.lines.includes('night.start=22:30'));
  assert.ok(imported.lines.includes('daemon.disk_power_probe_interval=120'));
  assert.equal(imported.customPresets.length, 1);
});

test('parseConfigImportText supports raw settings.conf INI and filters unsafe/invalid entries', () => {
  const rawIni = [
    '[mode]',
    'global=smart',
    '[disk_colors]',
    'active=0 255 0',
    'idle=999 0 0',
    '[bios]',
    'write_risk_acknowledgement=v1:firmware-reversed:dxp4800_plus',
    '[hardware]',
    'profile=dxp8800',
    '[night]',
    'mode=on',
    'brightness_percent=30',
  ].join('\n');

  const imported = parseConfigImportText(rawIni);
  assert.equal(imported.format, 'ini');
  assert.deepEqual(imported.lines, [
    'mode.global=smart',
    'disk_colors.active=0 255 0',
    'night.mode=on',
    'night.brightness_percent=30',
  ]);
  // idle=999 0 0 + bios + hardware = 3 ignored entries
  assert.equal(imported.ignoredCount, 3);
});

test('parseConfigImportText rejects invalid schema or malformed payloads and merges custom presets by name', () => {
  assert.throws(() => parseConfigImportText(''), /为空/);
  assert.throws(() => parseConfigImportText('{bad json'), /JSON/);
  assert.throws(() => parseConfigImportText('{"schema":"other","settings":{}}'), /UGREEN工具箱/);

  const merged = mergeCustomLightingPresets(
    [{ id: '1', name: 'A', dots: ['#409eff', '#22d3ee', '#337ecc'], ini: { disk_colors: { active: '0 255 0' } } }],
    [
      { id: '2', name: 'A', dots: ['#ff0000', '#00ff00', '#0000ff'], ini: { disk_colors: { active: '255 0 0' } } },
      { id: '3', name: 'B', dots: ['#ffffff', '#cccccc', '#999999'], ini: { disk_colors: { active: '255 255 255' } } },
    ],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].ini.disk_colors?.active, '255 0 0');
});

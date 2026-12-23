# UGREEN NAS Hardware

`ugreenctl` is an open-source Linux userspace hardware-management utility for
UGREEN NAS systems. Its command-line interface lets you inspect hardware and
manage supported models' LEDs, fans, AC-power recovery, and wake settings.
Use it over SSH or as a hardware backend for another application.

[中文文档](README.zh-CN.md) · [Downloads](https://github.com/BearHero520/UGREEN-NAS-Hardware/releases) ·
[Compatibility catalog](docs/COMPATIBILITY.md) · [Issues](https://github.com/BearHero520/UGREEN-NAS-Hardware/issues)

## Features

| Feature | What it provides |
| --- | --- |
| Model and hardware detection | Exact-model routing, available plugins, controllers, and capabilities. |
| Fans and temperatures | Fan RPM and PWM readings, CPU/HDD/NVMe temperatures, and guarded manual PWM control. |
| Automatic cooling | The `ugreenctl-fand` software daemon with recovered stock curves and custom configuration. |
| Power and wake | AC-power recovery policies, Wake-on-LAN (WOL), and RTC scheduled wake. |
| LED control | Model-dependent on/off, color, brightness, blink, and breathing effects, plus an optional `ugreen_leds_cli` argument-compatible entry point. |
| Disk mapping and location | Physical SATA/NVMe bay mapping and identification through LEDs where the mapping is confirmed. |

Availability and validation are recorded separately for each model and feature.
The catalog covers 25 target models; physical validation remains incomplete.
Check compatibility and read the local state before using controls. Fan and
AC-recovery commands use model `.so` plugins; LED/disk and WOL/RTC commands use
their own built-in profiles.

LED commands run through this repository's built-in C backend. The optional
`ugreen_leds_cli` compatibility executable is also built here; no external LED
command-line tool needs to be installed.

For a graphical interface on fnOS, see the companion application
[UGreen Control](https://github.com/BearHero520/UGreen-Control).

## Requirements

- Linux x86/x86_64 or ARM64. ARM64 does not provide x86 Super I/O port access.
- Root or appropriate device permissions for hardware access.
- For source builds: a C11 compiler, CMake 3.20+, and Make/Ninja. Python 3.10+ is used for packaging and related tests.

See the [Linux NAS deployment guide](docs/LINUX_DEPLOYMENT.zh-CN.md) for runtime
libraries, persistent paths, and services on fnOS, Debian/Ubuntu, PVE, Unraid,
and TrueNAS SCALE. Deployment instructions do not imply physical validation on every system.

## Download and quick start

[v0.4.0](https://github.com/BearHero520/UGREEN-NAS-Hardware/releases/tag/v0.4.0)
provides Linux x86_64 and aarch64 archives, manifests and `SHA256SUMS`. This is a
stable software release; the catalog covers 25 target models with model-specific
experimental capabilities and physical validation still pending. See the [release notes](docs/RELEASE_v0.4.0.zh-CN.md).

Download the archive for your architecture and compare its `sha256sum` output
with its entry in `SHA256SUMS`. For x86_64, extract and check without installing:

```sh
tar -xzf ugreenctl-almighty-0.3.0-linux-x86_64.tar.gz
cd ugreenctl-almighty-0.3.0-linux-x86_64
./usr/local/bin/ugreenctl --version
./usr/local/bin/ugreenctl --plugin-dir ./usr/local/lib/ugreenctl/models models
./usr/local/bin/ugreenctl led list --json
./usr/local/bin/ugreenctl network wol models
./usr/local/bin/ugreenctl power rtc-wake models
```

For ARM64, use the `aarch64` archive and directory. Each archive contains four
programs, ten model plugins, compatibility metadata and documentation. Keep the
`usr/local/` layout intact; these checks do not install or start services. The
`ugreenctl-almighty` filename prefix is retained from the existing packaging format.

Verified models receive normal write support. A firmware-reversed model can
expose only guarded writes with explicit acknowledgement while physical
validation is pending. A profile in the models/ directory is not a claim that
its controls work.

## Support matrix and implemented firmware paths

The firmware version below is the evidence used to implement the path. It is
not a promise that an untested firmware upgrade has the same behavior.

| Exact model (plugin) | Firmware evidence implemented | Available functions | Validation status |
| --- | --- | --- | --- |
| DX4600 / DX4600+ / DX4600 Pro (`dx4600`) | Official UGOS Pro `1.17.0.0095`, build `20260630.111337`, kernel `6.12.30+` | `sys` fan, AC recovery, WOL, scheduled wake | Firmware-reversed; no physical write validation. PWM is limited to `40..255`; writes need `--force --apply`. |
| DXP4800 Plus / DXP4800 Pro (`dxp4800plus`) | `1.17.0.95` | CPU/system fan readings and PWM, AC recovery, WOL, scheduled wake | Normal hwmon fan control and AC recovery are verified. Direct fallback, WOL, and scheduled wake still need `--force --apply`. |
| DXP4800 (`dxp4800`) | UGOS Pro `1.17.0.0095`, build `20260630.111337`, kernel `6.12.30+` | System fan, AC recovery, WOL, scheduled wake | Firmware-reversed; no physical write validation. Every write needs `--force --apply`. |
| DXP4800S (`dxp4800s`) | UGOS Pro `1.17.0.0095`, build `20260630.111337`, kernel `6.12.30+` | `sys` fan, AC recovery, WOL, scheduled wake | Firmware-reversed; no physical write validation. PWM is limited to `40..255`; writes need `--force --apply`. |
| DXP480T Plus (`dxp480tplus`) | UGOS Pro `1.17.0.95`, build `20260630.111337`, kernel `6.12.30+` | Fan readings, `cpu`/`all` PWM, AC recovery, WOL, scheduled wake | Direct `cpu` and `all` (`sys1`/`sys2`) Super I/O upshift/downshift writes are physically validated (`--force --apply` retained). WOL and scheduled wake await controlled physical validation. |
| DXP6800 Pro (`dxp6800pro`) | UGOS Pro `1.17.0.0095`, build `20260630.111337`, kernel `6.12.30+` | CPU/paired-system fans, AC recovery, WOL, scheduled wake | Firmware-reversed; no physical write validation. Every write needs `--force --apply`. |
| DXP6800 Plus (`dxp6800plus`) | UGOS Pro `1.20.0.0142` | CPU/paired-system fans, AC recovery, WOL, scheduled wake | Physical validation was reported by the user; detailed scope is unavailable. Guarded writes still require `--force --apply`; actual wake remains unverified. |
| DXP6800 (`dxp6800`) | UGOS Pro `1.20.0.0142` | CPU/paired-system fans, AC recovery; independent built-in WOL/RTC commands | Firmware-reversed; physical validation pending. `stock-6800` adopts Pro parameters; the factory curve is unknown. Writes require `--force --apply`. |
| DXP2800 EM26 (`dxp2800`) | UGOS Pro 1.20.0.0142, exact `EM_DXP2800_V1.0.26` | Single sys fan PWM/RPM, AC recovery, custom curves; built-in explicit WOL/RTC | Firmware-reversed, physical validation pending; PWM 40..255, `--force --apply`. [Evidence](docs/DXP2800_EM26_SUPPORT.md). |
| DXP8800 (`dxp8800`) | UGOS Pro `1.20.0.0142` | CPU/paired-system fans, AC recovery, `stock-8800` / custom curves; built-in explicit WOL/RTC | Firmware-reversed; physical validation pending. `stock-8800` uses recovered 1.17 `dxp8800.conf` defaults. Writes require `--force --apply`. [Evidence](docs/DXP8800_SUPPORT.zh-CN.md). |
| DXP8800 Pro (`dxp8800pro`) | UGOS Pro `1.20.0.0142` | CPU/paired-system fans, AC recovery, `stock-8800pro` / custom curves; built-in explicit WOL/RTC | Firmware-reversed; physical validation pending. `stock-8800pro` uses recovered 1.17 `dxp8800.conf` defaults. Writes require `--force --apply`. [Evidence](docs/DXP8800_PRO_AUDIT.zh-CN.md). |
| DXP8800 Plus | Model records | Model detection | Fan/power plugin remains a placeholder. |

Fan/power writes require exact DMI matching. LED commands use their own
compiled profiles with exact DMI or firmware-proven ARM device-tree identity,
controller identity and ownership checks. ARM GPIO control without the stock
driver requires the explicit `ugreenctl-ledd` holder; GPIO line ownership is
kept until the holder stops. The all-model integration is still in progress;
see the [LED evidence](docs/ALL_MODELS_LED_EVIDENCE.zh-CN.md) and
[disk evidence](docs/ALL_MODELS_DISK_EVIDENCE.zh-CN.md). The machine-readable [compatibility catalog](models/compatibility.json)
and [hardware support document](docs/HARDWARE_SUPPORT.md) are the authoritative
records of evidence and safeguards.

## Build

Build on an x86/x86_64 or ARM64 Linux host. The x86 Super I/O transport is
unavailable on ARM64; compiling the utility does not enable unsupported controls:

    cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
    cmake --build build
    ctest --test-dir build --output-on-failure
    sudo cmake --install build

For a build-tree run, point the CLI at the generated plugins:

    ./build/ugreenctl --plugin-dir ./build/models models
    sudo ./build/ugreenctl --plugin-dir ./build/models info

## One-command scripts

On Debian/Ubuntu or a suitable Linux host, copy or clone the repository and run:

    sh ./scripts/install.sh --install-deps

This optionally installs the build prerequisites using the NAS package manager,
builds the project, and installs ugreenctl to /usr/local. Omit
--install-deps when CMake and a C compiler are already installed.
TrueNAS SCALE should use a prebuilt archive in a persistent dataset as described
in the deployment guide; do not install build prerequisites into its protected system.

For a build-tree run without installing files:

    sh ./scripts/run.sh models
    sudo sh ./scripts/run.sh info
    sh ./scripts/run.sh fan set cpu 120
    sudo sh ./scripts/run.sh --apply fan set cpu 120

The last command is the only one that writes the fan register. The script
does not add --apply itself.

## CLI usage, inputs, and outputs

The general command form is:

```sh
ugreenctl [options] <command> [arguments]
```

Put global options before older fan/power commands. The built-in LED/disk
commands also accept `--json`, `--apply`, and `--force` after the command.
The CLI identifies the NAS from its exact
DMI product name; `--model` selects a plugin but never spoofs the identity or
bypasses the match.

| Input | Meaning |
| --- | --- |
| `--plugin-dir <dir>` | Directory containing the model plugins. Use `./build/models` with a build-tree binary; an installed binary uses its install-time default. |
| `--model <plugin-id>` | Select a discovered plugin explicitly, for example `dxp4800plus`. The exact local DMI name must still match. |
| `--apply` | Perform a write. Without it, every write command is only a preview. |
| `--force` | Acknowledge a firmware-reversed or experimental write path when that model requires it. It does not bypass the DMI, controller-owner, chip-ID, lock, or PWM-floor checks. |

| Command and input | Output on success |
| --- | --- |
| `models` | One line per plugin: `<plugin-id>  <display name>  <capabilities>`. No NAS hardware is accessed. |
| `info` | Selected model and controller, then startup/WOL policy and each available fan-status line. A partially unavailable read is reported as a warning on standard error. |
| `thermal status` | One machine-readable line: `cpu_celsius=<n> cpu_peak_celsius=<n> hdd_celsius=<n> ssd_celsius=<n>`. A value of `-1` means that source was unavailable. |
| `fan status` | One line per fan: `<fan-id>: pwm=<0-255|unknown> mode=<manual|auto|unknown> tach=<n> rpm=<n>`. |
| `fan set <fan-id> <pwm>` | `<pwm>` is an integer from `0` to `255`; accepted fan IDs depend on the exact model. The real write output is `<fan-id> fan PWM set to <pwm>`. |
| `power startup get` | `on`, `off`, `restore`, or `unknown`. |
| `power startup set <on|off|restore>` | `startup policy set to <policy>` after an applied write. `last` is accepted as an alias for `restore`. |
| `network wol models` | Independent exact-model WOL profiles and whether an explicit interface is required. |
| `network wol get [--interface NAME]` | `on` or `off`; an unreadable or ambiguous state fails with an error. |
| `network wol set <on|off> [--interface NAME]` | `WOL on/off; driver readback verified; shutdown wake unverified` after an applied write. |
| `power rtc-wake models` | Independent exact-model RTC profiles. Does not consult WOL eligibility or load plugins. |
| `power rtc-wake get` | Scheduled wake as a Unix epoch (UTC). |
| `power rtc-wake set <positive-unix-epoch>` | `RTC alarm set: <epoch>; interface readback verified; actual power-on unverified` after an applied, forced write. |
| `power rtc-wake clear` | `RTC alarm cleared: 0; interface readback verified; actual power-on unverified` after an applied, forced write. |

`led list/status/set/on/off/identify` and `disk list/map/locate` are available
through the built-in profiles. See [the LED command guide](docs/LED_CONTROL.zh-CN.md)
for experimental write requirements, mapping evidence and compatibility behavior.

Fan IDs are deliberately model-specific: DXP4800 Plus/Pro accepts `cpu` and
`sys`; DXP4800 and DXP4800S accept `sys`; DXP6800, DXP6800 Plus and DXP6800 Pro
accept `cpu` and paired `sys`; and DXP480T Plus accepts `cpu` and `all`. Always start with
`fan status` on the exact NAS before choosing a target.

### Read, preview, then apply

```sh
# Read-only commands: their values are printed to standard output.
sudo ugreenctl info
sudo ugreenctl fan status
sudo ugreenctl power startup get
sudo ugreenctl network wol get

# Preview: succeeds without changing hardware.
ugreenctl fan set cpu 120
# dry-run: would set the fan PWM
# rerun with --apply to write hardware state

# Apply a normal verified write (root/CAP_SYS_RAWIO is normally required).
sudo ugreenctl --apply fan set cpu 120
# cpu fan PWM set to 120

# Firmware-reversed writes need the additional acknowledgement.
sudo ugreenctl --force --apply network wol set on
# WOL on; driver readback verified; shutdown wake unverified
sudo ugreenctl --force --apply power rtc-wake set 1893452400
# RTC alarm set: 1893452400; interface readback verified; actual power-on unverified
```

WOL/RTC use independent built-in profiles. List them with `network wol models`
and `power rtc-wake models`; a fan plugin is not required. If automatic NIC
mapping is unconfirmed, specify the real physical Ethernet interface, for example
`network wol get --interface enp1s0`. RTC alarms must be more than 60 seconds in
the future; ARM alarms require minute alignment. Writes also check RTC/system
UTC synchronisation. See the [current wake evidence](docs/ALL_MODELS_WAKE_EVIDENCE.zh-CN.md).

Successful commands exit with status `0`. Invalid input, an unsupported
feature, an unmatched model, a missing privilege, or a safety check failure
returns a non-zero status and writes a descriptive `error: ...` line to
standard error. Do not parse human-readable status text as a stable API; the
documented one-line `thermal status` output is the suitable compact status
format.

DXP4800S has one recovered `sysfan1` channel. The plugin calls it `sys`, and
exposes a guarded manual range of 40-255:

    sudo ugreenctl --force --apply fan set sys 120
    sudo ugreenctl --force --apply power startup set restore

DX4600, DX4600+, and DX4600 Pro use their own firmware-derived single-fan map
and the same guarded `sys` target. The three exact DMI names select the
`dx4600` plugin; prefix matching is not used:

    sudo ugreenctl --force --apply fan set sys 120
    sudo ugreenctl --force --apply power startup set restore
    sudo ugreenctl --force --apply network wol set on

The recovered `stock-4600` profile preserves the official daemon's effective
mode-2 thresholds and PWM points through `ugreenctl-fand`, while retaining the
project's non-stop safety floor. LED, beeper, and SATA MMIO operations are not
exposed.

On fnOS, WOL does not depend on a literal `eth0`/`eth1`. If both stock names
are absent, the DX4600 route enumerates physical PCI Ethernet adapters, rejects
virtual/bond/bridge devices, requires the official two-port topology, sorts by
PCI address, and verifies Magic Packet support and post-write state. Any other
physical-adapter count is rejected.

DXP6800 Pro is firmware-reversed and has not yet had a physical write
validation. It exposes the stock CPU path and the stock paired-system-fan path;
both still require `--force --apply`:

    sudo ugreenctl --force --apply fan set cpu 120
    sudo ugreenctl --force --apply fan set sys 120
    sudo ugreenctl --force --apply power startup set restore

`sys` sets both firmware-proven system PWM outputs with the same value. The
stock `hwmonitor` thermal curve is a user-space service, so it is not exposed
as a hardware automatic mode. The recovered register map and validation limits
are in [docs/DXP6800_PRO_REVERSE_ENGINEERING.md](docs/DXP6800_PRO_REVERSE_ENGINEERING.md).

The stock automatic mode is a user-space `hwmonitor` temperature daemon, not
an IT8613 hardware-auto switch. `ugreenctl-fand` is this project's guarded
software-curve replacement: it samples Linux temperatures and submits PWM
updates through `ugreenctl`. Its configuration inputs, invocation, and
machine-readable state-file output are documented in
[docs/FAN_CURVE.md](docs/FAN_CURVE.md).

DXP6800 and DXP6800 Plus retain separate exact-model mappings and use the same
`cpu` / paired `sys` command names. Their `stock-6800` and `stock-6800plus`
software profiles adopt Pro parameters at the user's request; neither is a
recovered factory curve. See [DXP6800 evidence](docs/DXP6800_SUPPORT.zh-CN.md)
and [DXP6800 Plus evidence](docs/DXP6800_1.20_FIRMWARE_CHECK.zh-CN.md).

Scheduled wake uses the firmware-derived Linux RTC path, not a BIOS or LED
register. It uses a separate exact-model RTC table and needs
`--force --apply`; see
[docs/SCHEDULED_POWER_FIRMWARE_EVIDENCE.md](docs/SCHEDULED_POWER_FIRMWARE_EVIDENCE.md).

For DXP480T Plus, direct `cpu` and `all` (`sys1`/`sys2`) upshift and downshift
writes have physical feedback (tested 2026-12-07). Normal hwmon writes require --apply and retain exact DMI
matching, the vendor-driver conflict guard, the IT8613 identity check, and the
PWM floor:

    sudo ugreenctl --apply fan set cpu 120
    sudo ugreenctl --apply fan set all 120

With hwmon present, the `all` target follows the vendor's two-system-fan
transaction in vendor order. When `it87` was intentionally unloaded and the
`it8613` hwmon node is absent, direct `cpu` uses control `0x17`, duty `0x73`;
direct `all` writes the system pair in order `0x16`/`0x6b`, then `0x1e`/`0x7b`.
Its three tachometers remain visible, but independent system-fan writes remain
hidden. The direct path refuses to run while any vendor interface or `it87` owns
the controller, checks chip identity and the process lock, and requires
`--force --apply` even after physical validation of both targets.

## Safety

- Every IT8613 plugin refuses to touch the controller while `/proc/it86`
  is active, avoiding concurrent register access.
- Each controller access takes an advisory lock at
  /run/ugreenctl-it8613.lock.
- Direct I/O requires root or CAP_SYS_RAWIO.
- Manual PWM disables hardware automatic control for that channel. DX4600 and
  DXP4800S stock automatic control is software-based, so stop or replace the
  stock daemon before manual use and keep temperatures independently monitored.

Before use outside UGREEN NAS firmware, unload the vendor module if it is
active:

    sudo modprobe -r ug_it86x_sio       # DX4600 / DXP4800S / DXP4800 branch
    sudo modprobe -r ug_it86x_cpufan    # DXP4800 Plus / DXP480T / DXP6800 branch

## Maintaining compatibility

The machine-readable [compatibility catalog](models/compatibility.json) is the
release-facing record for every model. Before adding a plugin, follow the
[new-model intake template](docs/NEW_MODEL_TEMPLATE.md). In particular, use
exact DMI names, declare a support level, and record firmware evidence. Do not
promote a profile-only plugin to read-only or supported based on a similar
model.

## Documentation

- [LEDs, disk bays, and CLI compatibility](docs/LED_CONTROL.zh-CN.md): parameters, disk location, and model-specific limits.
- [Automatic fan curves](docs/FAN_CURVE.md): `ugreenctl-fand` configuration, invocation, and status output.
- [Persistent AC-power recovery](docs/AC_RECOVERY_PERSISTENCE.zh-CN.md): saved policies and service lifecycle behavior.
- [Linux NAS deployment](docs/LINUX_DEPLOYMENT.zh-CN.md): runtime libraries, installation paths, and services.
- [Experimental N76 control](docs/N76_DIRECT_CONTROL.zh-CN.md): the explicit userspace path and unverified outputs.
- [Hardware support and evidence](docs/HARDWARE_SUPPORT.md): controller mappings, firmware evidence, and physical validation.
- [Architecture and plugins](docs/ARCHITECTURE.md) and [reproducible builds](docs/BUILD_REPRODUCIBILITY.zh-CN.md): development and validation.

## Contributing and feedback

[Open an issue](https://github.com/BearHero520/UGREEN-NAS-Hardware/issues) to report
a problem or share model-validation results. Pull requests for code and documentation
are welcome. Include the exact model, OS/kernel and tool versions, command, and
relevant output. Remove personal information such as serial numbers and MAC addresses from logs.

## Support the author

If this project helps you, a ⭐ **Star** is a lovely way to help others discover it.
If you would like, you can also buy the author a coffee to support continued
model adaptation, testing, and maintenance. Donations are entirely optional;
using the project, sharing feedback, and spreading the word also mean a lot. Thank you!

| Alipay | WeChat Pay |
| --- | --- |
| ![Optional donation via Alipay](https://raw.githubusercontent.com/BearHero520/UGREEN-NAS-Hardware/main/docs/assets/donate/alipay.jpg) | ![Optional donation via WeChat Pay](https://raw.githubusercontent.com/BearHero520/UGREEN-NAS-Hardware/main/docs/assets/donate/wechat.png) |

Click an image to view it at full size.

## License, vendor firmware, and evidence

This repository's own source code and documentation are available under the
[MIT License](LICENSE). That license applies only to this repository; it does
not grant rights to UGREEN firmware, drivers, trademarks, or other vendor
materials.

Vendor firmware is used only as clean-room analysis evidence. This project
independently implements observed behavior, interfaces, and register maps; it
does not link, include, or redistribute vendor driver source, binaries, or
firmware images. Using this project does not grant permission to copy,
distribute, or modify vendor firmware.

The firmware version and validation status for every implemented model appear
in the support matrix above. Detailed evidence is in the
[hardware support document](docs/HARDWARE_SUPPORT.md), the
[compatibility catalog](models/compatibility.json), and the model reverse-
engineering records. This project is not affiliated with or endorsed by UGREEN.

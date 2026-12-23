# DXP8800 风扇与来电恢复（2026-12-22）

## 结论

按用户授权，新增精确 `DXP8800` 支持：独立 `dxp8800.so` 插件、独立 IT8613 通道映射、
CPU / 成对系统 PWM、三路 RPM 与来电恢复。保留 `--force --apply`、IT8613 芯片识别、
所有者互斥、进程锁、PWM `40..255` 安全下限与写后回读。自动温控为 `stock-8800` 软件守护，
使用已恢复的 UGOS 1.17 `dxp8800.conf` 默认点（与 1.20 路由一致，不声称恢复了 1.20
全部默认配置，也不声称已完成实机验证）。`DXP8800 Plus`、`DXP8800 Ultra` 不随本次接入开放。

## 输入与证据

- 官网机型对应记录：`models/official-products.json`（`official_product_id=12`，`DXP8800`，对应通用包 `x86-1.20`）。
- 原包：`E:\工作台\固件\6800plus.img`（UGOS Pro `1.20.0.0142`，内核 `6.18.15`），
  SHA-256：`73862c9c619f3e8b2279252326654f4915234dc8f437a71eb9a0067a724062c5`。
- 复用只读提取目录：`firmware-inbox/work/dxp6800plus/`。
- 关键内核模块与守护程序：
  - `kernel/usr/lib/modules/6.18.15/kernel/drivers/ugreen/dxp480t/ug_it86x-cpufan.ko`
    SHA-256：`dbecee7bcd4920fdc685a3162e7b7402ac12ee0994e7a87f43d1ce08da87ed4b`
  - `fw/usr/sbin/hwmonitor-480t`
    SHA-256：`079d7a703e3ebd87aa59540712cba443c67e6863c5decaff187c06e5bcaa1541`
  - 既有 UGOS 1.17 `dxp8800.conf`
    SHA-256：`976f3c260cb81858e897d971b6b8862e6cc5aa5e9ab5840b21b2e959fb8741d7`

## 机型分支与寄存器映射

- `fw/usr/sbin/ug-load-drive.sh:85`：`[[ "$model" =~ "DXP8800" ]]` 加载 `ug_it86x-cpufan`。
- `fw/etc/startpre.d/hwmonitor.sh`：将精确 `DXP8800` 路由到 `hwmonitor-480t`。
- `ug_it86x-cpufan.ko.analysis.txt` 反汇编证据（对 `g_product` 与 `"DXP8800"` 做 7 字节 `strncmp`，覆盖精确 `DXP8800`）：

| 能力 | 原厂分支及证据 | 寄存器 / 通道 |
| --- | --- | --- |
| 控制器 | `it87x_init` 校验 `0x8613` | IT8613，配置端口 `0x2e/0x2f`，LDN 4，HWM `0xa35/0xa36` |
| CPU PWM | `set_cpu_fan.isra.0`：`0xa11..0xa27` 7 字节比较 `"DXP8800"` 跳至 `0x996` | hwmon `pwm2`；直控清 `0x16` bit 7，写 `0x6b` |
| 系统 PWM | `set_fan.isra.0`：`0xc62..0xc78` 7 字节比较 `"DXP8800"` 跳至 `0xd11` | hwmon 成对写 `pwm3`/`pwm4`；直控清 `0x17`/`0x1e` bit 7，写 `0x73`/`0x7b` |
| RPM | `fan_read`：`0x3e5..0x401` 7 字节比较 `"DXP8800"` 接第三路读取 | CPU `0x0e/0x19`；系统 1 `0x0f/0x1a`；系统 2 `0x80/0x81` |
| 来电恢复 | `set_bios.isra.0` `0x460`；`startup_read` `0x710` | 配置寄存器 `0xf2/0xf4`（`on`/`off`/`restore`） |

- `curve-annotated.txt:1042..1051`：`hwmonitor-480t` 在 `0x991f..0x9945` 对 `"DXP8800"` 做 7 字节比较，选择 `/etc/default/dxp8800.conf`（`g_DISK_TOTAL=8`、`g_NVME_TOTAL=3`）。
- 运行时依然仅接受精确 DMI `"DXP8800"`，不放行任意前缀；所有写入保护、hwmon 优先且仅 `-ENODEV` 回退直控、以及缺失 CPU/存储传感器保护均保持不变。

## 静态推断与待验证项

- 上述寄存器与路由为 1.20 固件静态反汇编证据，曲线默认点来自 1.17 `dxp8800.conf`；尚无目标 `DXP8800` 实机转速、PWM 响应、长时温控或断电来电恢复实测记录。
- `models/wake_profiles.c` 已有 `DXP8800` 精确条目，但 WOL 自动网口映射数仍为 0，维持现状不新增未确认自动映射。
- LED 控制仍保持独立控制平面，不随本次 BIOS/风扇接入改动。

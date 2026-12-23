#define _GNU_SOURCE

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "fan/thermal_curve.h"

static void fail(const char *message)
{
    (void)fprintf(stderr, "FAIL: %s\n", message);
    exit(EXIT_FAILURE);
}

static void write_file(const char *path, const char *content)
{
    FILE *stream = fopen(path, "w");
    if (stream == NULL || fputs(content, stream) < 0 || fclose(stream) != 0) {
        fail("cannot write fixture");
    }
}

static void test_nvme_composite(const char *root)
{
    char path[512];
    char error[256] = {0};
    struct ugreenctl_thermal_snapshot snapshot;
    struct ugreenctl_fan_curve_config config;
    struct ugreenctl_fan_curve_plan cool, hot;
    unsigned int cool_pwm, hot_pwm;
    const char *names[] = {"nvme", "nvme-pci", "nvme"};
    const char *composite[] = {"29850", "29850", "39850"};
    const char *secondary[] = {"82850", "83850", "39850"};
    const char *files[] = {"name", "temp1_input", "temp1_label", "temp2_input",
                           "temp3_input", "temp3_label"};
    size_t i, j;

    for (i = 0; i < 3; ++i) {
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu", root, i + 2);
        if (mkdir(path, 0700) != 0) fail("cannot create NVMe fixture");
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu/name", root, i + 2);
        write_file(path, names[i]);
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu/temp1_input", root, i + 2);
        write_file(path, composite[i]);
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu/temp1_label", root, i + 2);
        write_file(path, "Composite\n");
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu/temp3_input", root, i + 2);
        write_file(path, secondary[i]);
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu/temp3_label", root, i + 2);
        write_file(path, "Sensor 2\n");
    }
    (void)snprintf(path, sizeof(path), "%s/hwmon4/temp2_input", root);
    write_file(path, "47850");
    if (ugreenctl_read_thermal_snapshot(&snapshot, error, sizeof(error)) != 0 ||
        snapshot.ssd_celsius != 39 || snapshot.cpu_celsius != 43 ||
        snapshot.cpu_peak_celsius != 70 || snapshot.hdd_celsius != 52) {
        fail("NVMe must use highest Composite, not internal sensor maximum");
    }
    /* Isolate the NVMe contribution to the fan curve. */
    snapshot.cpu_celsius = snapshot.cpu_peak_celsius = 30;
    snapshot.hdd_celsius = -1;
    ugreenctl_fan_curve_config_defaults(&config);
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &cool,
                                         error, sizeof(error)) != 0 ||
        cool.system_pwm >= 255) fail("secondary sensor forced full fan speed");
    (void)snprintf(path, sizeof(path), "%s/hwmon3/temp1_input", root);
    write_file(path, "83850");
    if (ugreenctl_read_thermal_snapshot(&snapshot, error, sizeof(error)) != 0 ||
        snapshot.ssd_celsius != 83) fail("hot Composite was suppressed");
    snapshot.cpu_celsius = snapshot.cpu_peak_celsius = 30;
    snapshot.hdd_celsius = -1;
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &hot,
                                         error, sizeof(error)) != 0 ||
        hot.system_pwm != 255 || hot.system_pwm <= cool.system_pwm) {
        fail("hot Composite did not raise fan speed to maximum");
    }
    (void)snprintf(path, sizeof(path), "%s/nvme-stock.conf", root);
    write_file(path, "profile=stock-480tplus\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0)
        fail("cannot load NVMe stock regression profile");
    (void)unlink(path);
    snapshot.ssd_celsius = 39;
    if (ugreenctl_fan_curve_evaluate(&config, &snapshot, &cool_pwm,
                                    error, sizeof(error)) != 0 || cool_pwm != 70)
        fail("cool Composite changed stock single-output PWM");
    snapshot.ssd_celsius = 83;
    if (ugreenctl_fan_curve_evaluate(&config, &snapshot, &hot_pwm,
                                    error, sizeof(error)) != 0 || hot_pwm != 128)
        fail("hot Composite did not raise stock single-output PWM");
    /* A missing label does not change the kernel's fixed channel mapping. */
    (void)snprintf(path, sizeof(path), "%s/hwmon3/temp1_label", root);
    (void)unlink(path);
    if (ugreenctl_read_thermal_snapshot(&snapshot, error, sizeof(error)) != 0 ||
        snapshot.ssd_celsius != 83) fail("unlabelled Composite was lost");
    /* Missing, malformed and out-of-range Composite must not use Sensor 2. */
    (void)snprintf(path, sizeof(path), "%s/hwmon2/temp1_input", root);
    (void)unlink(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon3/temp1_input", root);
    write_file(path, "invalid");
    (void)snprintf(path, sizeof(path), "%s/hwmon4/temp1_input", root);
    write_file(path, "999999");
    if (ugreenctl_read_thermal_snapshot(&snapshot, error, sizeof(error)) != 0 ||
        snapshot.ssd_celsius != -1) fail("invalid Composite used secondary sensor");
    snapshot.hdd_celsius = -1;
    config.require_storage_sensor = true;
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &hot,
                                         error, sizeof(error)) != -ENODATA ||
        hot.system_pwm != 255) fail("missing storage failsafe was lost");
    for (i = 0; i < 3; ++i) {
        for (j = 0; j < sizeof(files) / sizeof(files[0]); ++j) {
            (void)snprintf(path, sizeof(path), "%s/hwmon%zu/%s", root, i + 2, files[j]);
            (void)unlink(path);
        }
        (void)snprintf(path, sizeof(path), "%s/hwmon%zu", root, i + 2);
        (void)rmdir(path);
    }
}

int main(void)
{
    char temporary[] = "./ugreenctl-thermal-XXXXXX";
    char path[512];
    struct ugreenctl_fan_curve_config config;
    struct ugreenctl_thermal_snapshot snapshot;
    struct ugreenctl_fan_curve_plan plan;
    char error[256] = {0};
    unsigned int pwm;
    int smart_temperature;
    unsigned char smart_data[512] = {0};

    if (mkdtemp(temporary) == NULL) {
        fail("cannot create temporary directory");
    }
    (void)snprintf(path, sizeof(path), "%s/hwmon0", temporary);
    if (mkdir(path, 0700) != 0) fail("cannot create CPU fixture");
    (void)snprintf(path, sizeof(path), "%s/hwmon0/name", temporary);
    write_file(path, "coretemp\n");
    (void)snprintf(path, sizeof(path), "%s/hwmon0/temp10_input", temporary);
    write_file(path, "43000\n");
    (void)snprintf(path, sizeof(path), "%s/hwmon0/temp11_input", temporary);
    write_file(path, "70000\n");
    (void)snprintf(path, sizeof(path), "%s/hwmon1", temporary);
    if (mkdir(path, 0700) != 0) fail("cannot create HDD fixture");
    (void)snprintf(path, sizeof(path), "%s/hwmon1/name", temporary);
    write_file(path, "drivetemp\n");
    (void)snprintf(path, sizeof(path), "%s/hwmon1/temp1_input", temporary);
    write_file(path, "52000\n");
    if (setenv("UGREENCTL_THERMAL_HWMON_ROOT", temporary, 1) != 0) fail("cannot set env");
    if (ugreenctl_read_thermal_snapshot(&snapshot, error, sizeof(error)) != 0 ||
        snapshot.cpu_celsius != 43 || snapshot.cpu_peak_celsius != 70 ||
        snapshot.hdd_celsius != 52 || snapshot.ssd_celsius != -1) {
        fail("thermal snapshot did not classify hwmon sensors");
    }
    test_nvme_composite(temporary);
    smart_data[2] = 190;
    smart_data[7] = 42;
    smart_data[14] = 194;
    smart_data[19] = 47;
    if (ugreenctl_parse_ata_smart_temperature(smart_data, sizeof(smart_data),
                                               &smart_temperature) != 0 ||
        smart_temperature != 47) {
        fail("ATA SMART parser did not prefer Temperature_Celsius");
    }
    memset(smart_data, 0, sizeof(smart_data));
    smart_data[2] = 190;
    smart_data[7] = 42;
    if (ugreenctl_parse_ata_smart_temperature(smart_data, sizeof(smart_data),
                                               &smart_temperature) != 0 ||
        smart_temperature != 42) {
        fail("ATA SMART parser did not use Airflow_Temperature fallback");
    }
    ugreenctl_fan_curve_config_defaults(&config);
    if (ugreenctl_fan_curve_evaluate(&config, &snapshot, &pwm, error, sizeof(error)) != 0 ||
        pwm != 158) {
        fail("fan curve did not use the hottest source");
    }
    (void)snprintf(path, sizeof(path), "%s/stock.conf", temporary);
    write_file(path, "profile=stock-4800\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0) {
        fail("cannot load DXP4800 stock profile");
    }
    snapshot = (struct ugreenctl_thermal_snapshot){
        .cpu_celsius = 70, .hdd_celsius = -1, .ssd_celsius = -1, .cpu_peak_celsius = 70
    };
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 128 || plan.system_pwm != 128) {
        fail("DXP4800 stock channels did not preserve recovered points");
    }
    write_file(path, "profile=stock-4600\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0) {
        fail("cannot load DX4600 stock profile");
    }
    if (config.cpu.stop != 40 || config.cpu.start != 45 ||
        config.hdd.stop != 30 || config.hdd.start != 35 ||
        config.ssd.stop != 35 || config.ssd.start != 40 ||
        config.system_pwm.idle != 64 || config.system_pwm.mid != 152 ||
        config.system_pwm.full != 228 || config.system_pwm.maximum != 255) {
        fail("DX4600 stock profile did not apply vendor mode 2 adjustments");
    }
    snapshot = (struct ugreenctl_thermal_snapshot){
        .cpu_celsius = 70, .hdd_celsius = -1, .ssd_celsius = -1, .cpu_peak_celsius = 70
    };
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 152 || plan.system_pwm != 152) {
        fail("DX4600 stock channel did not preserve recovered effective points");
    }
    (void)snprintf(path, sizeof(path), "%s/stock.conf", temporary);
    write_file(path, "profile=stock-4800plus\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0) {
        fail("cannot load DXP4800 Plus stock profile");
    }
    if (config.failure_threshold != 3 || config.beep_on_failure || config.beep_repeat_seconds != 60 ||
        config.failsafe_pwm != 255) {
        fail("legacy configuration defaults changed");
    }
    write_file(path, "profile=stock-4800plus\ninterval_seconds=2\n"
                     "failure_threshold=5\nbeep_on_failure=true\n"
                     "beep_repeat_seconds=42\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0 ||
        config.failure_threshold != 5 || !config.beep_on_failure || config.beep_repeat_seconds != 42 ||
        config.failsafe_pwm != 255) {
        fail("failure options were not loaded");
    }
    write_file(path, "failure_threshold=1\nbeep_repeat_seconds=1\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0)
        fail("minimum alarm values rejected");
    write_file(path, "failure_threshold=1000\nbeep_repeat_seconds=86400\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0)
        fail("maximum alarm values rejected");
    write_file(path, "failure_threshold=0\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) == 0)
        fail("zero failure threshold accepted");
    write_file(path, "failure_threshold=1001\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) == 0)
        fail("excessive failure threshold accepted");
    write_file(path, "beep_repeat_seconds=0\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) == 0)
        fail("zero alarm interval accepted");
    write_file(path, "beep_repeat_seconds=86401\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) == 0)
        fail("excessive alarm interval accepted");
    write_file(path, "beep_on_failure=invalid\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) == 0)
        fail("invalid alarm boolean accepted");
    write_file(path, "profile=stock-4800plus\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0)
        fail("cannot reload DXP4800 Plus profile");
    snapshot = (struct ugreenctl_thermal_snapshot){
        .cpu_celsius = 65, .hdd_celsius = 42, .ssd_celsius = -1, .cpu_peak_celsius = 65
    };
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 108 || plan.system_pwm != 110) {
        fail("DXP4800 Plus stock channels did not preserve recovered points");
    }
    write_file(path, "profile=stock-480tplus\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0) {
        fail("cannot load DXP480T Plus stock profile");
    }
    snapshot = (struct ugreenctl_thermal_snapshot){
        .cpu_celsius = 80, .hdd_celsius = 70, .ssd_celsius = 50, .cpu_peak_celsius = 80
    };
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 140 || plan.system_pwm != 100) {
        fail("DXP480T Plus stock channels did not preserve recovered points");
    }
    write_file(path, "profile=stock-6800pro\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0) {
        fail("cannot load DXP6800 Pro stock profile");
    }
    snapshot = (struct ugreenctl_thermal_snapshot){
        .cpu_celsius = 46, .hdd_celsius = 39, .ssd_celsius = -1, .cpu_peak_celsius = 46
    };
    if (ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 103 || plan.system_pwm != 97) {
        fail("DXP6800 Pro stock channels did not preserve recovered points");
    }
    write_file(path, "profile=stock-6800plus\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0 ||
        ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 103 || plan.system_pwm != 97 ||
        !config.system_cpu_floor_enabled || config.system_cpu_floor_start_pwm != 125 ||
        config.system_cpu_floor_end_pwm != 220) {
        fail("DXP6800 Plus compatibility preset must retain Pro points and CPU floor");
    }
    write_file(path, "profile=stock-6800\ninterval_seconds=2\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0 ||
        ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 103 || plan.system_pwm != 97 ||
        !config.system_cpu_floor_enabled || config.system_cpu_floor_start_pwm != 125 ||
        config.system_cpu_floor_end_pwm != 220) {
        fail("DXP6800 compatibility preset must retain Pro points and CPU floor");
    }
    write_file(path, "profile=stock-8800\ninterval_seconds=2\n");
    snapshot.cpu_celsius = 38; snapshot.cpu_peak_celsius = 38;
    snapshot.hdd_celsius = 30; snapshot.ssd_celsius = 40;
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0 ||
        ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 70 || plan.system_pwm != 64 ||
        config.system_cpu_floor_start_pwm != 135 || config.system_cpu_floor_end_pwm != 210) {
        fail("DXP8800 must retain its own CPU points and system floor");
    }
    write_file(path, "profile=stock-8800pro\ninterval_seconds=2\n");
    snapshot.cpu_celsius = 38; snapshot.cpu_peak_celsius = 38;
    snapshot.hdd_celsius = 30; snapshot.ssd_celsius = 40;
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != 0 ||
        ugreenctl_fan_curve_evaluate_plan(&config, &snapshot, &plan, error, sizeof(error)) != 0 ||
        plan.cpu_pwm != 70 || plan.system_pwm != 64 ||
        config.system_cpu_floor_start_pwm != 135 || config.system_cpu_floor_end_pwm != 210) {
        fail("DXP8800 Pro must retain its own CPU points and system floor");
    }
    snapshot.cpu_celsius = -1;
    snapshot.cpu_peak_celsius = -1;
    if (ugreenctl_fan_curve_evaluate(&config, &snapshot, &pwm, error, sizeof(error)) != -ENODATA ||
        pwm != 255) {
        fail("missing CPU temperature did not use failsafe PWM");
    }
    write_file(path, "profile=stock-4800gt\nfailure_threshold=0\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != -ERANGE)
        fail("GT profile accepted an invalid failure threshold");
    write_file(path, "profile=stock-4800gt\nbeep_repeat_seconds=86401\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) != -ERANGE)
        fail("GT profile accepted an invalid alarm interval");
    write_file(path, "profile=stock-4800gt\ninterval_seconds=2\nfailsafe_pwm=255\n");
    if (ugreenctl_fan_curve_load_config(path, &config, error, sizeof(error)) ||
        config.minimum_pwm != 40 || config.failsafe_pwm != 198)
        fail("GT profile must normalize its safety limits");
    /* Golden results from official eight-point configuration, including
     * round-to-nearest and interpolation before upper/lower clamps. */
    const int gt_cases[][5] = {
        {0,0,0,40,68}, {70,40,50,40,80}, {72,42,52,43,100},
        {75,45,55,53,131}, {80,50,60,70,144}, {85,55,65,98,169},
        {90,58,70,126,194}, {95,60,75,159,198}, {100,65,80,187,198},
        {80,59,0,70,198}, {80,0,71,70,197}, {100,0,0,187,68},
        {0,-1,55,40,131}, {125,125,125,187,198}
    };
    for (size_t i=0; i<sizeof(gt_cases)/sizeof(gt_cases[0]); ++i) {
        snapshot=(struct ugreenctl_thermal_snapshot){.cpu_celsius=gt_cases[i][0],
            .cpu_peak_celsius=gt_cases[i][0],.hdd_celsius=gt_cases[i][1],.ssd_celsius=gt_cases[i][2]};
        if (ugreenctl_fan_curve_evaluate_plan(&config,&snapshot,&plan,error,sizeof(error)) ||
            plan.cpu_pwm!=(unsigned)gt_cases[i][3] || plan.system_pwm!=(unsigned)gt_cases[i][4])
            fail("GT eight-point policy differs from golden firmware result");
    }
    snapshot=(struct ugreenctl_thermal_snapshot){.cpu_celsius=30,.cpu_peak_celsius=90,.hdd_celsius=40,.ssd_celsius=50};
    if (ugreenctl_fan_curve_evaluate_plan(&config,&snapshot,&plan,error,sizeof(error)) || plan.cpu_pwm!=126)
        fail("GT must use hottest CPU sample");
    snapshot.cpu_celsius=snapshot.cpu_peak_celsius=-1;
    if (ugreenctl_fan_curve_evaluate_plan(&config,&snapshot,&plan,error,sizeof(error))!=-ENODATA ||
        plan.cpu_pwm!=198 || plan.system_pwm!=198) fail("GT CPU sensor failsafe must be 198");
    snapshot.cpu_celsius=snapshot.cpu_peak_celsius=40;
    snapshot.hdd_celsius=snapshot.ssd_celsius=-1; config.require_storage_sensor=true;
    if (ugreenctl_fan_curve_evaluate_plan(&config,&snapshot,&plan,error,sizeof(error))!=-ENODATA ||
        plan.cpu_pwm!=198 || plan.system_pwm!=198) fail("GT storage sensor failsafe must be 198");
    config.failsafe_pwm=255;
    if (!ugreenctl_fan_curve_validate_config(&config,error,sizeof(error))) fail("GT unsafe failsafe accepted");
    (void)unsetenv("UGREENCTL_THERMAL_HWMON_ROOT");
    (void)snprintf(path, sizeof(path), "%s/hwmon0/name", temporary); (void)unlink(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon0/temp10_input", temporary); (void)unlink(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon0/temp11_input", temporary); (void)unlink(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon1/name", temporary); (void)unlink(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon1/temp1_input", temporary); (void)unlink(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon0", temporary); (void)rmdir(path);
    (void)snprintf(path, sizeof(path), "%s/hwmon1", temporary); (void)rmdir(path);
    (void)snprintf(path, sizeof(path), "%s/stock.conf", temporary); (void)unlink(path);
    (void)rmdir(temporary);
    return EXIT_SUCCESS;
}

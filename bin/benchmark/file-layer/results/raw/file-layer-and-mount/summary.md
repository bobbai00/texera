<!--
  ~ Licensed to the Apache Software Foundation (ASF) under one
  ~ or more contributor license agreements.  See the NOTICE file
  ~ distributed with this work for additional information
  ~ regarding copyright ownership.  The ASF licenses this file
  ~ to you under the Apache License, Version 2.0 (the
  ~ "License"); you may not use this file except in compliance
  ~ with the License.  You may obtain a copy of the License at
  ~
  ~   http://www.apache.org/licenses/LICENSE-2.0
  ~
  ~ Unless required by applicable law or agreed to in writing,
  ~ software distributed under the License is distributed on an
  ~ "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  ~ KIND, either express or implied.  See the License for the
  ~ specific language governing permissions and limitations
  ~ under the License.
  -->

# File-layer benchmark: every measure

## Part 1: medians

| Phase | Workload | Operation | Unit | LakeFS 1.80 | Our layer on S3 | LakeFS ÷ S3 |
|---|---|---|---|---|---|---|
| read | environment | list a whole version (first read) | ms | 137 (n=3, 136–162) | 92.2 (n=3, 91.8–96.7) | 1.48 |
| read | environment | list a whole version (again) | ms | 56.5 (n=15, 40.3–66.8) | 0.325 (n=15, 0.204–1.19) | 173.82 |
| read | environment | diff two versions (first read) | ms | 20.9 (n=3, 20.3–21.7) | 65.6 (n=3, 65.2–67.4) | 0.32 |
| read | environment | diff two versions (again) | ms | 8.2 (n=15, 7.52–11.9) | 4.06 (n=15, 2.16–15.9) | 2.02 |
| read | environment | first byte of a small file, presigned link | ms | 0.901 (n=600, 0.509–22.4) | 0.874 (n=600, 0.474–27.8) | 1.03 |
| read | model | first byte of the large file, presigned link | ms | 4.61 (n=30, 3.86–17.7) | 5 (n=30, 3.43–13.5) | 0.92 |
| read | model | read the large file, one client, presigned link | MB/s | 2,638 (n=9, 2,203–3,046) | 2,839 (n=9, 1,719–3,020) | 0.93 |
| read | model | 1 clients read the large file, presigned link | MB/s | 2,958 (n=3, 2,931–3,024) | 3,018 (n=3, 2,840–3,098) | 0.98 |
| read | model | 1 clients read the large file, presigned link: errors | count | 0 (n=3, 0–0) | 0 (n=3, 0–0) |  |
| read | environment | 1 clients read small files, presigned link | files/s | 1,111 (n=3, 1,033–1,434) | 1,614 (n=3, 1,313–1,662) | 0.69 |
| read | environment | 1 clients read small files, presigned link: errors | count | 0 (n=3, 0–0) | 0 (n=3, 0–0) |  |
| read | model | 10 clients read the large file, presigned link | MB/s | 3,414 (n=3, 3,407–3,461) | 3,448 (n=3, 3,360–3,465) | 0.99 |
| read | model | 10 clients read the large file, presigned link: errors | count | 0 (n=3, 0–0) | 0 (n=3, 0–0) |  |
| read | environment | 10 clients read small files, presigned link | files/s | 8,829 (n=3, 8,344–10,462) | 11,860 (n=3, 9,150–12,508) | 0.74 |
| read | environment | 10 clients read small files, presigned link: errors | count | 0 (n=3, 0–0) | 0 (n=3, 0–0) |  |
| read | model | 50 clients read the large file, presigned link | MB/s | 3,296 (n=3, 3,274–3,302) | 3,302 (n=3, 3,300–3,329) | 1.00 |
| read | model | 50 clients read the large file, presigned link: errors | count | 0 (n=3, 0–0) | 0 (n=3, 0–0) |  |
| read | environment | 50 clients read small files, presigned link | files/s | 11,811 (n=3, 11,371–13,216) | 14,943 (n=3, 13,870–16,592) | 0.79 |
| read | environment | 50 clients read small files, presigned link: errors | count | 0 (n=3, 0–0) | 0 (n=3, 0–0) |  |
| read | environment | first byte of a small file, LakeFS server | ms | 0.536 (n=600, 0.286–2.82) |  |  |
| read | model | first byte of the large file, LakeFS server | ms | 4.47 (n=30, 3.72–9.24) |  |  |
| read | model | read the large file, one client, LakeFS server | MB/s | 2,834 (n=9, 2,099–3,038) |  |  |
| read | model | 1 clients read the large file, LakeFS server | MB/s | 3,001 (n=3, 2,995–3,003) |  |  |
| read | model | 1 clients read the large file, LakeFS server: errors | count | 0 (n=3, 0–0) |  |  |
| read | environment | 1 clients read small files, LakeFS server | files/s | 1,330 (n=3, 1,248–1,569) |  |  |
| read | environment | 1 clients read small files, LakeFS server: errors | count | 0 (n=3, 0–0) |  |  |
| read | model | 10 clients read the large file, LakeFS server | MB/s | 3,025 (n=3, 2,990–3,038) |  |  |
| read | model | 10 clients read the large file, LakeFS server: errors | count | 0 (n=3, 0–0) |  |  |
| read | environment | 10 clients read small files, LakeFS server | files/s | 12,343 (n=3, 11,292–12,733) |  |  |
| read | environment | 10 clients read small files, LakeFS server: errors | count | 0 (n=3, 0–0) |  |  |
| read | model | 50 clients read the large file, LakeFS server | MB/s | 2,955 (n=3, 2,942–2,965) |  |  |
| read | model | 50 clients read the large file, LakeFS server: errors | count | 0 (n=3, 0–0) |  |  |
| read | environment | 50 clients read small files, LakeFS server | files/s | 15,272 (n=3, 15,045–15,347) |  |  |
| read | environment | 50 clients read small files, LakeFS server: errors | count | 0 (n=3, 0–0) |  |  |
| write | environment | upload a version | ms | 109,019 (n=3, 70,362–112,439) | 109,092 (n=3, 97,031–172,622) | 1.00 |
| write | environment | commit | ms | 118 (n=3, 97.5–122) | 87.9 (n=3, 87.5–209) | 1.34 |
| write | environment | upload one changed file | ms | 224 (n=3, 135–234) | 91 (n=3, 66.5–110) | 2.46 |
| write | environment | commit one changed file | ms | 104 (n=3, 73.7–129) | 64.2 (n=3, 63.5–107) | 1.62 |
| write | environment | bytes added to the bucket by one changed file | bytes | 2,041,038 (n=3, 2,041,011–2,041,233) | 3,192,531 (n=3, 3,152,496–3,192,531) | 0.64 |
| write | environment | rows added to LakeFS's database | rows | -294 (n=3, -465–-247) |  |  |
| write | environment | bucket bytes of the repository | bytes | 455,429,759 (n=3, 455,429,675–455,430,116) | 457,732,602 (n=3, 457,652,532–457,732,602) | 0.99 |
| write | model | upload a version | ms | 15,670 (n=3, 12,003–16,497) | 13,044 (n=3, 10,744–14,163) | 1.20 |
| write | model | commit | ms | 73.2 (n=3, 59.4–84.3) | 8.62 (n=3, 7.8–8.66) | 8.49 |
| write | dataset | upload a version | ms | 84,213 (n=3, 55,110–86,735) | 94,606 (n=3, 63,076–95,416) | 0.89 |
| write | dataset | commit | ms | 110 (n=3, 79–145) | 63.9 (n=3, 60.5–84.6) | 1.73 |
| write | environment as one archive | upload a version | ms | 1,256 | 999 | 1.26 |
| write | environment as one archive | commit | ms | 72.4 | 7.9 | 9.16 |

## Part 2: medians over runs

### publish

- **juicefs**: 1 ok, 0 failed. fs=juicefs; env_s=32.6; env_files=13,345; env_links=4; model_s=2.39; dataset_s=24; dataset_files=10,000
- **seaweedfs**: 1 ok, 0 failed. fs=seaweedfs; env_s=8.71; env_files=13,345; env_links=4; model_s=2.26; dataset_s=11.4; dataset_files=10,000

### start

- **copy-files**: 5 ok, 0 failed. prepare_s=2.56 (n=5, 2.44–2.58); python_s=1.81 (n=5, 1.76–1.83); cold_s=4.32 (n=5, 4.25–4.37); modules=1,413 (n=5, 1,413–1,413); same_mount_s=0.611 (n=5, 0.572–0.635); warm_s=0.611 (n=5, 0.572–0.635)
- **copy-archive**: 5 ok, 0 failed. prepare_s=0.417 (n=5, 0.393–0.446); python_s=0.663 (n=5, 0.647–0.701); cold_s=1.07 (n=5, 1.04–1.15); modules=1,413 (n=5, 1,413–1,413); same_mount_s=0.591 (n=5, 0.58–0.62); warm_s=0.591 (n=5, 0.58–0.62)
- **geesefs**: 5 ok, 0 failed. prepare_s=0.0265 (n=5, 0.0248–0.0657); python_s=5.01 (n=5, 4.93–5.55); cold_s=5.04 (n=5, 4.96–5.61); modules=1,413 (n=5, 1,413–1,413); same_mount_s=1.94 (n=5, 1.92–1.96); warm_prepare_s=0.0197 (n=5, 0.0188–0.0224); warm_s=5.06 (n=5, 4.95–5.31)
- **geesefs-cache**: 5 ok, 0 failed. prepare_s=0.0164 (n=5, 0.0161–0.017); python_s=4.98 (n=5, 4.9–5.21); cold_s=5 (n=5, 4.92–5.23); modules=1,413 (n=5, 1,413–1,413); same_mount_s=1.93 (n=5, 1.9–1.97); warm_prepare_s=0.0193 (n=5, 0.0191–0.0281); warm_s=4.98 (n=5, 4.84–5.24)
- **juicefs**: 5 ok, 0 failed. prepare_s=0.524 (n=5, 0.524–0.528); python_s=1.86 (n=5, 1.83–2.2); cold_s=2.38 (n=5, 2.36–2.73); modules=1,413 (n=5, 1,413–1,413); same_mount_s=0.829 (n=5, 0.813–0.854); warm_prepare_s=0.524 (n=5, 0.523–0.526); warm_s=1.58 (n=5, 1.56–1.6)
- **seaweedfs**: 5 ok, 0 failed. prepare_s=0.454 (n=5, 0.425–0.455); python_s=1.48 (n=5, 1.46–1.56); cold_s=1.92 (n=5, 1.89–2.01); modules=1,413 (n=5, 1,413–1,413); same_mount_s=0.762 (n=5, 0.728–0.827); warm_prepare_s=0.344 (n=5, 0.333–0.445); warm_s=1.77 (n=5, 1.73–1.85)
- **geesefs-hash**: 5 ok, 0 failed. prepare_s=0.0174 (n=5, 0.0159–0.0922); python_s=2.83 (n=5, 2.72–2.92); cold_s=2.85 (n=5, 2.73–3.01); modules=1,413 (n=5, 1,413–1,413); same_mount_s=0.803 (n=5, 0.787–0.817); warm_prepare_s=0.0182 (n=5, 0.0163–0.0203); warm_s=2.76 (n=5, 2.69–2.8)
- **copy-files-hash**: 5 ok, 0 failed. prepare_s=2.44 (n=5, 2.4–2.54); python_s=0.647 (n=5, 0.639–0.689); cold_s=3.13 (n=5, 3.06–3.18); modules=1,413 (n=5, 1,413–1,413); same_mount_s=0.596 (n=5, 0.592–0.616); warm_s=0.596 (n=5, 0.592–0.616)

### walk

- **copy-archive**: 5 ok, 0 failed. prepare_s=0.395 (n=5, 0.364–0.461); entries=15,413 (n=5, 15,413–15,413); walk_s=0.0456 (n=5, 0.0451–0.0463); walk_again_s=0.0427 (n=5, 0.0415–0.0434)
- **geesefs**: 5 ok, 0 failed. prepare_s=0.0198 (n=5, 0.0161–0.0247); entries=15,408 (n=5, 15,408–15,408); walk_s=0.484 (n=5, 0.472–0.486); walk_again_s=0.157 (n=5, 0.154–0.162)
- **juicefs**: 5 ok, 0 failed. prepare_s=0.524 (n=5, 0.524–0.524); entries=15,413 (n=5, 15,413–15,413); walk_s=0.596 (n=5, 0.575–0.609); walk_again_s=0.542 (n=5, 0.522–0.562)
- **seaweedfs**: 5 ok, 0 failed. prepare_s=0.333 (n=5, 0.333–0.343); entries=15,413 (n=5, 15,413–15,413); walk_s=0.414 (n=5, 0.398–0.429); walk_again_s=0.0483 (n=5, 0.0463–0.0499)

### read-large

- **copy-files**: 5 ok, 0 failed. bytes=2,147,483,648 (n=5, 2,147,483,648–2,147,483,648); prepare_s=1.32 (n=5, 0.933–1.72); read_s=0.352 (n=5, 0.23–0.724); mb_per_s=1,624 (n=5, 1,248–2,301)
- **geesefs**: 5 ok, 0 failed. bytes=2,147,483,648 (n=5, 2,147,483,648–2,147,483,648); prepare_s=0.0609 (n=5, 0.058–0.0635); read_s=1.23 (n=5, 1.16–1.27); mb_per_s=1,741 (n=5, 1,690–1,848)
- **juicefs**: 5 ok, 0 failed. bytes=2,147,483,648 (n=5, 2,147,483,648–2,147,483,648); prepare_s=0.607 (n=5, 0.552–0.609); read_s=0.919 (n=5, 0.695–1.05); mb_per_s=2,337 (n=5, 2,045–3,090)
- **seaweedfs**: 5 ok, 0 failed. bytes=2,147,483,648 (n=5, 2,147,483,648–2,147,483,648); prepare_s=0.465 (n=5, 0.455–0.495); read_s=1.24 (n=5, 0.914–1.33); mb_per_s=1,734 (n=5, 1,612–2,349)

### random-read

- **geesefs**: 3 ok, 0 failed. read_s=1.16 (n=3, 1.1–1.29); mb_per_s=232 (n=3, 207–245); p50_ms=5.05 (n=3, 4.94–5.82); p95_ms=6.88 (n=3, 6.59–8.37)
- **juicefs**: 3 ok, 0 failed. read_s=0.881 (n=3, 0.839–1.03); mb_per_s=305 (n=3, 261–320); p50_ms=3.89 (n=3, 3.8–4.74); p95_ms=7.15 (n=3, 6.27–8.33)
- **seaweedfs**: 3 ok, 0 failed. read_s=0.832 (n=3, 0.781–0.871); mb_per_s=323 (n=3, 308–344); p50_ms=1.84 (n=3, 1.59–1.91); p95_ms=10 (n=3, 9.97–10.8)

### dataset

- **copy-files**: 3 ok, 0 failed. files=10,000 (n=3, 10,000–10,000); bytes=1,024,000,000 (n=3, 1,024,000,000–1,024,000,000); read_s=1.9 (n=3, 1.89–2.1); files_per_s=5,250 (n=3, 4,753–5,277); mb_per_s=538 (n=3, 487–540)
- **geesefs**: 3 ok, 0 failed. files=10,000 (n=3, 10,000–10,000); bytes=1,024,000,000 (n=3, 1,024,000,000–1,024,000,000); prepare_s=0.0176 (n=3, 0.0163–0.0609); read_s=1.73 (n=3, 1.68–1.83); files_per_s=5,792 (n=3, 5,451–5,965); mb_per_s=593 (n=3, 558–611)
- **juicefs**: 3 ok, 0 failed. files=10,000 (n=3, 10,000–10,000); bytes=1,024,000,000 (n=3, 1,024,000,000–1,024,000,000); prepare_s=0.524 (n=3, 0.523–0.525); read_s=1.07 (n=3, 1.07–1.2); files_per_s=9,328 (n=3, 8,367–9,340); mb_per_s=955 (n=3, 857–956)
- **seaweedfs**: 3 ok, 0 failed. files=10,000 (n=3, 10,000–10,000); bytes=1,024,000,000 (n=3, 1,024,000,000–1,024,000,000); prepare_s=0.333 (n=3, 0.333–0.354); read_s=0.871 (n=3, 0.829–1.14); files_per_s=11,485 (n=3, 8,805–12,064); mb_per_s=1,176 (n=3, 902–1,235)

### posix

- **copy-files**: 1 ok, 0 failed. venv_python_is_link=False; venv_python_runs=False; pip_mode=0o644; probe_link_is_link=False; probe_link_target= (1 none); probe_script_mode=0o644; probe_hard_link_same_file=False; probe_link_count=1; probe_mtime_kept=False; bytecode_matches_source_time=False
- **copy-archive**: 1 ok, 0 failed. venv_python_is_link=True; venv_python_runs=True; pip_mode=0o755; probe_link_is_link=True; probe_link_target=a.txt; probe_script_mode=0o755; probe_hard_link_same_file=True; probe_link_count=2; probe_mtime_kept=True; bytecode_matches_source_time=True
- **geesefs**: 1 ok, 0 failed. venv_python_is_link=False; venv_python_runs=False; pip_mode=0o644; probe_link_is_link=False; probe_link_target= (1 none); probe_script_mode=0o644; probe_hard_link_same_file=False; probe_link_count=1; probe_mtime_kept=False; bytecode_matches_source_time=False
- **juicefs**: 1 ok, 0 failed. venv_python_is_link=True; venv_python_runs=True; pip_mode=0o755; probe_link_is_link=True; probe_link_target=a.txt; probe_script_mode=0o755; probe_hard_link_same_file=True; probe_link_count=2; probe_mtime_kept=True; bytecode_matches_source_time=True
- **seaweedfs**: 1 ok, 0 failed. venv_python_is_link=True; venv_python_runs=True; pip_mode=0o755; probe_link_is_link=True; probe_link_target=a.txt; probe_script_mode=0o755; probe_hard_link_same_file=True; probe_link_count=2; probe_mtime_kept=False; bytecode_matches_source_time=True

### restart

- **geesefs (kill)**: 3 ok, 0 failed. held_file.works_after_restart=False/False/False; held_file.failed_reads=798 (n=3, 798–798); held_file.gap_s=0.0208 (n=3, 0.0201–0.0234); held_file.last_reads_ok=False/False/False; held_file.stuck=False/False/False; new_opens.works_after_restart=True/True/True; new_opens.failed_reads=52 (n=3, 52–52); new_opens.gap_s=1.1 (n=3, 1.1–1.1); new_opens.last_reads_ok=True/True/True; new_opens.stuck=False/False/False
- **juicefs (kill)**: 3 ok, 0 failed. held_file.works_after_restart=True/True/True; held_file.failed_reads=0 (n=3, 0–0); held_file.gap_s=1.04 (n=3, 1.04–1.05); held_file.last_reads_ok=True/True/True; held_file.stuck=False/False/False; new_opens.works_after_restart=True/True/True; new_opens.failed_reads=0 (n=3, 0–0); new_opens.gap_s=1.04 (n=3, 1.04–1.05); new_opens.last_reads_ok=True/True/True; new_opens.stuck=False/False/False
- **seaweedfs (kill)**: 3 ok, 0 failed. held_file.works_after_restart=False/False/False; held_file.failed_reads=812 (n=3, 811–812); held_file.gap_s=0.0201 (n=3, 0.0201–0.0201); held_file.last_reads_ok=False/False/False; held_file.stuck=False/False/False; new_opens.works_after_restart=True/True/True; new_opens.failed_reads=65 (n=3, 65–66); new_opens.gap_s=1.33 (n=3, 1.33–1.35); new_opens.last_reads_ok=True/True/True; new_opens.stuck=False/False/False
- **juicefs (upgrade)**: 3 ok, 0 failed. held_file.works_after_restart=True/True/True; held_file.failed_reads=0 (n=3, 0–0); held_file.gap_s=0.0203 (n=3, 0.0202–0.0203); held_file.last_reads_ok=True/True/True; held_file.stuck=False/False/False; new_opens.works_after_restart=True/True/True; new_opens.failed_reads=0 (n=3, 0–0); new_opens.gap_s=0.0203 (n=3, 0.0203–0.0259); new_opens.last_reads_ok=True/True/True; new_opens.stuck=False/False/False
- **seaweedfs (upgrade)**: 3 ok, 0 failed. held_file.works_after_restart=True/True/True; held_file.failed_reads=0 (n=3, 0–0); held_file.gap_s=0.0203 (n=3, 0.0203–0.0203); held_file.last_reads_ok=True/True/True; held_file.stuck=False/False/False; new_opens.works_after_restart=True/True/True; new_opens.failed_reads=0 (n=3, 0–0); new_opens.gap_s=0.0203 (n=3, 0.0203–0.021); new_opens.last_reads_ok=True/True/True; new_opens.stuck=False/False/False; old_client_gone=True/True/True

### together

- **copy-files**: 3 ok, 0 failed. units=10 (n=3, 10–10); failed=0 (n=3, 0–0); all_ready_s=7.26 (n=3, 7–7.54); median_ready_s=7.21 (n=3, 6.95–7.51); server_cpu_s.vfb-pg=0.01 (n=3, 0.01–0.01); server_cpu_s.vfb-rustfs=39.6 (n=3, 36.6–49.1); server_cpu_s.vfb-lakefs=12.1 (n=3, 11.8–12.1); server_cpu_s.vfb-seaweedfs=0.03 (n=3, 0.02–0.03); server_cpu_s.file-service=0 (n=3, 0–0)
- **copy-archive**: 3 ok, 0 failed. units=10 (n=3, 10–10); failed=0 (n=3, 0–0); all_ready_s=2.2 (n=3, 2.16–2.25); median_ready_s=2.14 (n=3, 2.12–2.15); server_cpu_s.vfb-pg=0 (n=3, 0–0.01); server_cpu_s.vfb-rustfs=3.02 (n=3, 2.75–3.56); server_cpu_s.vfb-lakefs=0.01 (n=3, 0.01–0.01); server_cpu_s.vfb-seaweedfs=0.02 (n=3, 0.01–0.02); server_cpu_s.file-service=0.01 (n=3, 0–0.02)
- **geesefs**: 3 ok, 0 failed. units=10 (n=3, 10–10); failed=0 (n=3, 0–0); all_ready_s=7.53 (n=3, 7.43–7.73); median_ready_s=7.52 (n=3, 7.42–7.72); server_cpu_s.vfb-pg=2.28 (n=3, 2.27–2.29); server_cpu_s.vfb-rustfs=12.3 (n=3, 12.1–12.3); server_cpu_s.vfb-lakefs=16.5 (n=3, 16.4–17); server_cpu_s.vfb-seaweedfs=0.02 (n=3, 0.02–0.02); server_cpu_s.file-service=11.3 (n=3, 11.3–11.4)
- **juicefs**: 3 ok, 0 failed. units=10 (n=3, 10–10); failed=0 (n=3, 0–0); all_ready_s=4.07 (n=3, 4.07–4.23); median_ready_s=4.04 (n=3, 4.04–4.22); server_cpu_s.vfb-pg=2.42 (n=3, 2.4–2.47); server_cpu_s.vfb-rustfs=12.3 (n=3, 11.1–13.1); server_cpu_s.vfb-lakefs=0 (n=3, 0–0); server_cpu_s.vfb-seaweedfs=0.02 (n=3, 0.02–0.04); server_cpu_s.file-service=0 (n=3, 0–0.01)
- **seaweedfs**: 3 ok, 0 failed. units=10 (n=3, 10–10); failed=0 (n=3, 0–0); all_ready_s=3.3 (n=3, 3.21–3.37); median_ready_s=3.29 (n=3, 3.2–3.36); server_cpu_s.vfb-pg=0 (n=3, 0–0); server_cpu_s.vfb-rustfs=0.39 (n=3, 0.36–0.4); server_cpu_s.vfb-lakefs=0 (n=3, 0–0); server_cpu_s.vfb-seaweedfs=5.64 (n=3, 5.01–5.85); server_cpu_s.file-service=0.01 (n=3, 0–0.01)


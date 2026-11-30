# CarMove 课程实验快照（2026-11-30）

这份目录保存小车隔离实验的告警存储、相机适配、点云/网页源码及测试。它与仓库主应用分开，保留课堂实验版本，未覆盖主应用。不是全新机器的一键硬件部署包；ROS、相机驱动、模型权重及板端环境仍需另行配置。

## 已执行的课程测试

| 测试 | 执行者 | 结果 | 范围 |
| --- | --- | --- | --- |
| 0.59 / 0.60 / 0.61 边界值 | 用户 | 3 passed，0.12s | 模拟候选、临时 SQLite |
| 告警存储 | 用户 | 8 passed，0.23s | 正常、重复、异常等组件行为 |
| confirm 基本路径 B1–B7 | 用户 | 7 passed，0.26s | 实际函数路径与输出 |
| 实车浏览器 | 用户 | 1 流程、8 检查点通过，44.6s | 登录、视频、点云、看板、抓拍、收件箱、退出 |
| 本机模拟云端链路 | 用户 | C01通过，31.186 ms | 单条模拟候选，经HTTP入库并读回 |

以上用例存在重叠，不应相加为互不重复的业务场景数。测试以发现问题为目的；通过仅表示已覆盖场景未发现偏差。前两次实车浏览器运行暴露标题定位和消息通知预期两项测试设计问题，修正后由用户回归；原失败不删除。统计摘要见 [results-summary.json](results-summary.json)。原始截图、逐例结果、录像和完整报告留在本地，不公开上传。

## 组件测试入口

在 Linux / WSL 中先用独立 Python 环境安装 `pytest`，再从此目录运行：

```bash
python3 -m venv .venv
.venv/bin/python -m pip install pytest
COURSE_PYTHON="$PWD/.venv/bin/python" bash run-component-tests.sh
```

这是新增的可移植入口，不替代当时用户执行的板端脚本。`depth_camera_adapter/pointcloud/run_*_course.sh` 保留原板端目录记录，直接在其他电脑运行前需调整路径。测试只使用临时存储，不连接相机或车辆控制。新结果写入 `student_results/`，不进入版本库。

## 网页自动化

在 `depth_camera_adapter/dashboard_platform/web` 执行 `npm ci`。本机需安装 Chrome；测试会使用独立浏览器上下文。

- 模拟接口流程：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\run-course-browser-demo.ps1`。只操作合成抓拍；如缺录制依赖，执行 `npx playwright install ffmpeg`。
- 实车流程：先执行 `configure-course-account.ps1`，将测试账号加密保存在当前 Windows 用户的 `.local/`；然后执行 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\run-course-live.ps1 -BaseUrl "http://DEVICE_ADDRESS:8081"`。

实车测试从错误密码拒绝和正确表单登录开始，只读已有记录；打开消息会按页面行为标为已读。不会确认/忽略真实候选，不发运动、巡航、模型或重启指令。运行前由操作者确认车辆静止、视频和点云已启动且近7天有抓拍。账号、令牌、配置及新结果均留本地。源码中的私网默认地址只是实验环境配置，不是公网服务。

网页源码是本地实验镜像，不能仅凭其哈希证明板端部署版本。真实网页结果由用户实际执行记录支持。此次发布未重新执行正式测试，也未宣称验证了新环境安装。

## 报告与边界

[公开报告与可编辑 LaTeX](https://github.com/vreacode/cloud-edge-security-system/tree/course-20261130-testing/docs/carmove-course-20261130)。已补充单条本机模拟链路；独立云端AI、真实跨机器链路、识别精度和长期稳定性仍未验收；三台终端照片只支持同时查看的现场事实，房间连接延迟不是视频端到端延迟。

发布处理：文本以 LF 保存，并清理部分文件行尾空格；核心 `alerts.py` 和七条基本路径测试保持原始 SHA-256，未改业务逻辑。`source-sha256.json` 校验的是 Git 保存的公开快照字节。

## 本机模拟云端链路记录

[一条事件的 HTTP 接收、告警入库与读回脚本](edge-cloud-demo/README.md)。这是同机模拟，复用既有存储逻辑，不运行真实AI，不连接小车或公网。用户14:18执行C01通过，形成1条告警，单次31.186 ms；请求、接收、SQLite、源码哈希、日志与截图已核对。

## 结项新增：独立真实AI复核

见 [最小复核模块](cloud-ai-review/README.md) 和 [实测摘要](cloud-ai-review/measured-summary.json)。小车与电脑分别使用既有helmet.pt独立推理，真实候选经P2WLAN上的SSH/SCP传送，再由电脑本机HTTP提交FastAPI、形成独立SQLite告警并读回。内容正确性通过，传输至读回2036.418ms未达自定2000ms目标。直接HTTP推送超时；本次不是持续自动云端集成，不证明识别准确率提升。原C01及正式测试保留，未操作原监控数据库。

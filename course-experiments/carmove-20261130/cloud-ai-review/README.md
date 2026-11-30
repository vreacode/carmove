# 独立电脑端 AI 复核（课程结项补充）

本目录与小车已有监控系统并列，不改其配置、服务或数据库。电脑用 FastAPI 接收 multipart 候选 JSON 与 JPEG，重新运行从小车复制的 `helmet.pt`，按同一区域复核结论调用原 `AlertStore` 写入独立测试库。沿用同一模型不等于增加模型能力，也不能保证消除原模型误报。

- `review_service.py`：接收、校验、复核决策、独立入库及 HTTP 读回。
- `yolo_inference.py`：复用原 YOLOv5 代码与权重；CPU、640 输入、检测阈值 0.25。
- `edge_send.py`：小车一次采集、一次推理、经 P2WLAN 上报、读回验证；不调用运动接口。
- `relay_review.py`：直连入站受阻时，明确采用 P2WLAN SSH/SCP 传输，再调用电脑本机 HTTP 复核；不伪称直接 HTTP 推送成功。
- `test_review.py`：合成输入开发检查，不能替代实机链路结果。

判定规则：只比较与边缘目标框 IoU 不小于 0.20 的检测；云端 `head` 达 0.60 且无同区域高置信度 `helmet`，生成告警；反之只有高置信度 `helmet` 时不生成；冲突、缺失或低置信度保留 `needs_review`。后者只保留复核记录，不擅自写入正式告警。原模型的类别含义与训练数据有效性仍需人工核查。

## 部署

1. 在本目录建立 `.venv`，安装 `requirements.txt`；权重和 `yolov5_runtime/` 从已有小车代码复制，保留其第三方许可，不训练模型。
2. 电脑与小车加入同一 P2WLAN 房间（本次电脑 10.21.5.2，小车 10.21.5.4）。
3. 在电脑本目录运行：
   ```powershell
   .\.venv\Scripts\python.exe review_service.py --host 10.21.5.2 --port 8765 --result-dir "新的结果目录"
   ```
4. 将 `edge_send.py`、`yolo_inference.py` 和本轮私有 `access-token.txt` 复制至小车独立目录；不覆盖旧文件，不公开令牌。
5. 小车使用已有虚拟环境运行，`--runtime` 指向原模型目录。相机桥已启动时复用其快照，不与其争用 `/dev/video4`：
   ```bash
   python edge_send.py --url http://10.21.5.2:8765 --token-file access-token.txt --source http://127.0.0.1:9010/snapshot.jpg --prepare-only --result-dir 新的结果目录
   ```
6. 本轮直接 HTTP 连接超时，采用 SCP 中继，在电脑运行 `relay_review.py --remote <小车结果目录> --service-dir <本轮服务结果目录> --result-dir <新的中继结果目录>`。核对两端事件编号、图片 SHA256、边缘结果、云端结果、SQLite 读回及单调时钟耗时；以 `result.json` 的实际内容判断，不预设通过。结束只关闭本次临时复核进程，不停止原监控服务。

## 2026-11-30 实测

19:32:28 实拍帧在兼容处理后复用，19:34:58—19:35:00完成跨机传输及电脑复核。事件 `car-a5bee56e8caa4c4dad1ea7ae573dea1d`，两端均独立识别 head（约0.9058），独立SQLite形成1条auto告警，内容核对通过。传输加复核及读回2036.418ms，未达自定2000ms目标；电脑推理211.439ms。采集至最终结果含调试等待约151.846秒，不能称实时自动转发已达标。直接HTTP入站超时、路径兼容、相机占用、推理张量兼容等失败记录保留。原始结果目录名称中的时间只是分组标识，准确执行时间以JSON时间戳为准。

模拟降级必须显式传入 `--mode simulated`，结果会标记固定夹具，绝不作为真实推理。正式证据以实际结果目录为准，开发日志和历史候选重放分别记录。

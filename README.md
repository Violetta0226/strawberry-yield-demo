# 草莓植物工厂产量预测系统

本地运行的草莓识别、产量估算与生长预测 Web Demo。使用 Python 提供本机服务，前端采用原生 HTML、CSS 和 JavaScript，无需前端构建。支持日夜主题、图片与 MP4 导入、RTSP 快照、关键帧回放、单果复核及报告导出。

![F3 对合成短片进行完整巡检后的页面](preview/inspection.jpg)

图中为模型组提供的**合成测试短片**在已安装 F3 的环境中的运行结果，仅用于展示操作流程。仓库包含应用、推理适配器、界面资源和测试。模型组 SDK、权重、企业原片、实测表、复核记录及本机环境单独保管。

## 先打开界面

推荐 Python 3.12 和近期版本的 Edge 或 Chrome。克隆仓库后，在仓库根目录执行以下命令。

```powershell
python -X utf8 -m demo --adapter none
```

打开 [本地页面](http://127.0.0.1:8765/)，保持终端运行。可导入本机图片或视频、查看画面和切换主题。此模式显示模型未接入，不产生识别、估重和预测结果。端口已被占用时，在命令末尾加 `--port 8766` 并访问 [备用地址](http://127.0.0.1:8766/)。按 Ctrl+C 关闭服务。

## 接入模型组 F3

1. 向模型组取得 `Strawberry_PC_Model_SDK_F3_20261221` 完整包，保留原目录结构。将包内文件放进 `demo/vendor/pc_sdk_f3_20261221/`，确保该目录直接包含 `strawberry_sdk/`、`models/`、`examples/`、`requirements.txt` 和 `verify.py`。
2. 在 Windows 的 PowerShell 中运行以下命令，检查模型包并启动服务。使用 GPU 时按团队说明安装匹配的 PyTorch 和 torchvision。

```powershell
py -3.12 -m venv demo\.venv-pc
.\demo\.venv-pc\Scripts\python.exe -m pip install -r demo\requirements-pc.txt
.\demo\.venv-pc\Scripts\python.exe -X utf8 demo\vendor\pc_sdk_f3_20261221\verify.py
.\demo\.venv-pc\Scripts\python.exe -X utf8 -m demo --adapter pc
```

3. 打开 [本地页面](http://127.0.0.1:8765/)，在“运行详情”核对模型版本 `f3-e22 · 2026.12.21`。以后可双击 [启动模型.cmd](demo/启动模型.cmd)。在“高级设置”选择合成测试样片可体验完整巡检，分析使用原包中的 `examples/rack.mp4`，网页中的 H.264 副本仅供播放。

## 读懂结果

| 读数 | 计算口径 |
| --- | --- |
| 当前画面（颗） | 当前分析帧中的强观测，随选中帧变化 |
| 累计检出（次） | 跨帧观测次数，同一果实可在多帧被检出 |
| 全视频去重（颗） | 完整巡检完成后，按 F3 归并且纳入当前修订的独立实体统计。重复回放不增加总数 |

快速预览支持抽帧与非原生尺寸兼容预览，全片去重保持待统计。完整巡检需要原生 1920×1080、无旋转、约 30 fps、时间戳连续递增的 MP4 原片，单次上传上限 1 GiB。白平衡选项仅影响画面显示。

产量估算按具备有效标尺的实体汇总。生长预测区分新增达熟与实际采收量。缺少标定、身份或预测依据时保留待计算状态。

## 代码与验证

- [本地服务与接口](demo/app.py) · [F3 适配器](demo/adapters/pc_sdk.py) · [巡检任务](demo/pc_inspection.py) · [前端](demo/web/) · [测试](demo/tests/)
- [思源宋体授权说明](demo/web/assets/fonts/SOURCE-HAN-SERIF-LICENSE.txt)

以下基础测试可单独运行。第二条命令需要 Node.js。模型、企业素材和浏览器相关的集成测试另需对应的本地资源。

```powershell
python -X utf8 -m unittest demo.tests.test_contracts
node demo/tests/test_counts.cjs
```

仓库采用文件白名单。请将私有 SDK、权重、原始数据、运行记录和 RTSP 凭据留在本机。新增项目文件时核对 `.gitignore` 和待提交清单。

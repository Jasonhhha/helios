# H.E.L.I.O.S. — Local Superintelligence Shell

> **H.E.L.I.O.S.** (*Hyper-Engineered Local Intelligence & Orchestration System*)  
> 连接本机 Ollama（`qwen3.8:27b`）的对话界面。界面中央是一块能量晶体：可以合成一整块，也可以展开成符文阵；随模型的工作状态在平静、运行、超载、暴走四档之间变化。只用 Python 3.9+ 标准库，无需安装依赖。

## 启动

```bash
python3 -m harness ui
```

浏览器打开 `http://127.0.0.1:8787`。在本地终端运行时，会自动连接你的本机 Ollama（`127.0.0.1:11434`）。

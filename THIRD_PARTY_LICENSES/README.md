# 第三方许可证

本目录收录题有据 Windows 安装包所包含的运行时组件、内嵌前端资源与打包引导程序的许可证和 NOTICE。具体版本由 `backend/requirements.lock.txt` 与 `packaging/requirements-build.lock.txt` 锁定。

## 运行时组件

| 组件 | 版本 | 许可证文件 |
|---|---:|---|
| Python | 3.12 | `Python-3.12/` |
| asgiref | 3.12.1 | `asgiref-3.12.1/` |
| certifi | 2026.7.22 | `certifi-2026.7.22/` |
| charset-normalizer | 3.5.1 | `charset-normalizer-3.5.1/` |
| Django | 5.2.17 | `Django-5.2.17/` |
| idna | 3.20 | `idna-3.20/` |
| lxml（含 libxml2/libxslt 许可） | 6.1.1 | `lxml-6.1.1/` |
| mathml2omml | 0.0.2 | `mathml2omml-0.0.2/` |
| Pillow | 12.3.0 | `Pillow-12.3.0/` |
| PyMuPDF / MuPDF | 1.28.2 | `PyMuPDF-MuPDF-1.28.2/` |
| pywin32 | 312 | `pywin32-312/` |
| python-docx | 1.2.0 | `python-docx-1.2.0/` |
| requests | 2.34.2 | `requests-2.34.2/` |
| segno | 1.6.6 | `segno-1.6.6/` |
| sqlparse | 0.6.0 | `sqlparse-0.6.0/` |
| tzdata | 2026.4 | `tzdata-2026.4/` |
| typing_extensions | 4.16.0 | `typing_extensions-4.16.0/` |
| urllib3 | 2.8.0 | `urllib3-2.8.0/` |
| KaTeX | 0.18.9 | `KaTeX-0.18.9/` |
| js-draw（含 @js-draw/math、@melloware/coloris） | 1.33.0 | `js-draw-1.33.0/` |
| packaging | 26.3 | `packaging-26.3/` |
| setuptools 及其内嵌组件 | 84.0.0 | `setuptools-84.0.0/` |
| mathtypejx（源码内嵌，含 jure/mathtype MIT 与 transpect 字体映射 BSD 许可） | 0.1.0 | `mathtypejx-0.1.0/` |

## 打包组件

| 组件 | 版本 | 许可证文件 |
|---|---:|---|
| PyInstaller | 6.22.3 | `PyInstaller-6.22.3/` |
| Inno Setup | 7.1.0 | `Inno-Setup-7.1.0/` |

PyMuPDF/MuPDF 采用 AGPLv3 / 商业双许可。本目录保留其授权声明和完整 AGPLv3 文本。公开二进制发布还应在同一发布页提供该版本的对应源码：

- PyMuPDF 1.28.2：<https://github.com/pymupdf/PyMuPDF/tree/1.28.2>
- MuPDF 1.28.2：<https://mupdf.com/downloads/archive/mupdf-1.28.2-source.tar.gz>

许可证归各自权利人所有。本目录只是随发行物汇集其授权材料，不改变任何第三方组件的许可证。

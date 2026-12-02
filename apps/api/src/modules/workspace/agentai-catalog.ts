// AgentAI 公开模型目录快照（仅含图片与视频，共 23 个模型，不含密钥与账号价格）。
import type { AgentAiCatalogModel } from "../../../../../packages/contracts/src/agentai.js";
export const agentaiCatalogSnapshot: AgentAiCatalogModel[] = [
  {
    "model": "gpt-image-2.6-sunburst",
    "publicId": "gt-image-2.6-sunburst",
    "name": "GT Image 2.6 Sunb 高端版",
    "type": "image",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": true,
        "available_when": {
          "output_format": [
            "png",
            "jpeg"
          ]
        },
        "default": "1:1",
        "description": "图片的宽高比例。",
        "enum": [
          "1:1",
          "auto",
          "3:2",
          "2:3",
          "4:3",
          "3:4",
          "5:4",
          "4:5",
          "16:9",
          "9:16",
          "21:9",
          "9:21"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "图片比例"
        },
        "options": [
          {
            "description": "1024x1024 / 2048x2048 / 2880x2880",
            "is_default": true,
            "label": "1:1 正方形",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "由模型按画面内容选择比例 (有参考图时跟参考图形状)",
            "label": "自适应",
            "label_en": "Adaptive",
            "value": "auto"
          },
          {
            "description": "1536x1024 / 3072x2048 / 3456x2304",
            "label": "3:2 横版",
            "label_en": "3:2 Landscape",
            "value": "3:2"
          },
          {
            "description": "1024x1536 / 2048x3072 / 2304x3456",
            "label": "2:3 竖版",
            "label_en": "2:3 Portrait",
            "value": "2:3"
          },
          {
            "description": "1280x960 / 2560x1920 / 3200x2400",
            "label": "4:3 横版",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          },
          {
            "description": "960x1280 / 1920x2560 / 2400x3200",
            "label": "3:4 竖版",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "description": "1280x1024 / 2560x2048 / 3216x2576",
            "label": "5:4 横版",
            "label_en": "5:4 Landscape",
            "value": "5:4"
          },
          {
            "description": "1024x1280 / 2048x2560 / 2576x3216",
            "label": "4:5 竖版",
            "label_en": "4:5 Portrait",
            "value": "4:5"
          },
          {
            "description": "1920x1088 / 2048x1152 / 3840x2160",
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "1088x1920 / 1152x2048 / 2160x3840",
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "2016x864 / 2688x1152 / 3840x1648",
            "label": "21:9 超宽",
            "label_en": "21:9 Ultrawide",
            "value": "21:9"
          },
          {
            "description": "864x2016 / 1152x2688 / 1648x3840",
            "label": "9:21 超长",
            "label_en": "9:21 Extra tall",
            "value": "9:21"
          }
        ],
        "pixel_size": {
          "multiple_of": 16,
          "max_edge": 3840,
          "aspect_max": 3,
          "min_pixels": 1310720,
          "max_pixels": 8294400
        },
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的图片数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "frame_count": {
        "affects_l2": false,
        "available_when": {
          "output_format": [
            "gif"
          ]
        },
        "default": 9,
        "description": "GIF 动图的帧数 2–16，默认 9 帧；帧数越多动作越细，每帧画面越小。",
        "label": {
          "en": "Frame count",
          "zh": "动图帧数"
        },
        "max": 16,
        "min": 2,
        "required": false,
        "type": "int",
        "ui_widget": "slider"
      },
      "frame_duration_ms": {
        "affects_l2": false,
        "available_when": {
          "output_format": [
            "gif"
          ]
        },
        "default": 200,
        "description": "GIF 每一帧停留的时间，单位毫秒，20–655350，默认 200；数值越小播放越快。",
        "label": {
          "en": "Frame duration (ms)",
          "zh": "每帧时长（毫秒）"
        },
        "max": 655350,
        "min": 20,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "images": {
        "affects_l2": false,
        "description": "上传图片作为参考",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 26214400,
        "max_items": 16,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "text-to-image",
        "description": "生成模式: text-to-image=纯文本生成图片 / image-edit=基于已有图片编辑 / multi-reference=基于多张参考图融合生成. 该模型支持的具体模式见下方可选值.",
        "enum": [
          "text-to-image",
          "image-edit",
          "multi-reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文本描述, AI 从零生成图片",
            "is_default": true,
            "label": "文生图",
            "label_en": "Text to image",
            "value": "text-to-image"
          },
          {
            "description": "上传 1 张待编辑图, AI 按提示词改写",
            "label": "图编辑",
            "label_en": "Image edit",
            "ref_max": 1,
            "value": "image-edit"
          },
          {
            "label": "多图融合",
            "label_en": "Multi-image blend",
            "value": "multi-reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "moderation": {
        "affects_l2": false,
        "default": "low",
        "description": "宽松：减少对合规内容的误拦截（默认）；标准：使用模型默认审核强度。",
        "enum": [
          "low",
          "auto"
        ],
        "label": {
          "en": "Moderation",
          "zh": "内容审核"
        },
        "options": [
          {
            "description": "减少误拦截（默认）",
            "is_default": true,
            "label": "宽松",
            "label_en": "Relaxed",
            "value": "low"
          },
          {
            "description": "模型默认审核强度",
            "label": "标准",
            "label_en": "Standard",
            "value": "auto"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "output_format": {
        "affects_l2": false,
        "default": "jpeg",
        "description": "PNG 无损，文件较大；JPEG 体积小，适合分享与快速加载；GIF 为循环动图；SVG 为矢量图，可任意缩放不失真。",
        "enum": [
          "png",
          "jpeg",
          "gif",
          "svg"
        ],
        "label": {
          "en": "Output format",
          "zh": "输出格式"
        },
        "options": [
          {
            "description": "无损，体积大",
            "label": "PNG",
            "value": "png"
          },
          {
            "description": "有损，体积小",
            "is_default": true,
            "label": "JPEG",
            "value": "jpeg"
          },
          {
            "description": "循环动图，尺寸由帧数决定，不支持选比例和分辨率",
            "label": "GIF 动图",
            "label_en": "Animated GIF",
            "lane_coverage": {
              "supported": 4,
              "total": 8
            },
            "value": "gif"
          },
          {
            "description": "矢量图，可任意缩放不失真，不支持选比例、分辨率和画质",
            "label": "SVG 矢量图",
            "label_en": "SVG vector graphic",
            "lane_coverage": {
              "supported": 4,
              "total": 8
            },
            "value": "svg"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "available_when": {
          "output_format": [
            "png",
            "jpeg"
          ]
        },
        "default": "low",
        "description": "生成图片的质量。档位越高细节越好、价格越高。",
        "enum": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "label": {
          "en": "Image quality",
          "zh": "图片质量"
        },
        "options": [
          {
            "description": "成本最低",
            "is_default": true,
            "label": "低",
            "label_en": "Low",
            "lane_coverage": {
              "supported": 6,
              "total": 8
            },
            "value": "low"
          },
          {
            "description": "均衡",
            "label": "中",
            "label_en": "Medium",
            "lane_coverage": {
              "supported": 7,
              "total": 8
            },
            "value": "medium"
          },
          {
            "description": "细节与质感更好",
            "label": "高",
            "label_en": "High",
            "lane_coverage": {
              "supported": 7,
              "total": 8
            },
            "value": "high"
          },
          {
            "description": "生成更精细、出图更慢，价格明显更高",
            "label": "超高",
            "label_en": "Ultra",
            "lane_coverage": {
              "supported": 3,
              "total": 8
            },
            "value": "xhigh"
          },
          {
            "description": "生成最精细、出图最慢，价格最高",
            "label": "极致",
            "label_en": "Extreme",
            "lane_coverage": {
              "supported": 3,
              "total": 8
            },
            "value": "max"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "resolution": {
        "affects_l2": true,
        "available_when": {
          "output_format": [
            "png",
            "jpeg"
          ]
        },
        "default": "1K",
        "description": "图片清晰度。部分比例只能选部分分辨率。",
        "enum": [
          "1K",
          "2K",
          "4K"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "description": "约1024像素，生成速度快",
            "is_default": true,
            "label": "1K 标清",
            "label_en": "1K SD",
            "value": "1K"
          },
          {
            "description": "约2048像素，画质清晰",
            "label": "2K 高清",
            "label_en": "2K HD",
            "value": "2K"
          },
          {
            "description": "约2880-3840像素，超高清",
            "label": "4K 超清",
            "label_en": "4K Ultra HD",
            "value": "4K"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      }
    }
  },
  {
    "model": "gpt-image-2.6-flare",
    "publicId": "gt-image-2.6-flare",
    "name": "GT Image 2.6 Flare 快速版",
    "type": "image",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": true,
        "available_when": {
          "output_format": [
            "png",
            "jpeg"
          ]
        },
        "default": "1:1",
        "description": "图片的宽高比例。",
        "enum": [
          "1:1",
          "auto",
          "3:2",
          "2:3",
          "4:3",
          "3:4",
          "5:4",
          "4:5",
          "16:9",
          "9:16",
          "21:9",
          "9:21"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "图片比例"
        },
        "options": [
          {
            "description": "1024x1024 / 2048x2048 / 2880x2880",
            "is_default": true,
            "label": "1:1 正方形",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "由模型按画面内容选择比例 (有参考图时跟参考图形状)",
            "label": "自适应",
            "label_en": "Adaptive",
            "value": "auto"
          },
          {
            "description": "1536x1024 / 3072x2048 / 3456x2304",
            "label": "3:2 横版",
            "label_en": "3:2 Landscape",
            "value": "3:2"
          },
          {
            "description": "1024x1536 / 2048x3072 / 2304x3456",
            "label": "2:3 竖版",
            "label_en": "2:3 Portrait",
            "value": "2:3"
          },
          {
            "description": "1280x960 / 2560x1920 / 3200x2400",
            "label": "4:3 横版",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          },
          {
            "description": "960x1280 / 1920x2560 / 2400x3200",
            "label": "3:4 竖版",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "description": "1280x1024 / 2560x2048 / 3216x2576",
            "label": "5:4 横版",
            "label_en": "5:4 Landscape",
            "value": "5:4"
          },
          {
            "description": "1024x1280 / 2048x2560 / 2576x3216",
            "label": "4:5 竖版",
            "label_en": "4:5 Portrait",
            "value": "4:5"
          },
          {
            "description": "1920x1088 / 2048x1152 / 3840x2160",
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "1088x1920 / 1152x2048 / 2160x3840",
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "2016x864 / 2688x1152 / 3840x1648",
            "label": "21:9 超宽",
            "label_en": "21:9 Ultrawide",
            "value": "21:9"
          },
          {
            "description": "864x2016 / 1152x2688 / 1648x3840",
            "label": "9:21 超长",
            "label_en": "9:21 Extra tall",
            "value": "9:21"
          }
        ],
        "pixel_size": {
          "multiple_of": 16,
          "max_edge": 3840,
          "aspect_max": 3,
          "min_pixels": 1310720,
          "max_pixels": 8294400
        },
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的图片数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "frame_count": {
        "affects_l2": false,
        "available_when": {
          "output_format": [
            "gif"
          ]
        },
        "default": 9,
        "description": "GIF 动图的帧数 2–16，默认 9 帧；帧数越多动作越细，每帧画面越小。",
        "label": {
          "en": "Frame count",
          "zh": "动图帧数"
        },
        "max": 16,
        "min": 2,
        "required": false,
        "type": "int",
        "ui_widget": "slider"
      },
      "frame_duration_ms": {
        "affects_l2": false,
        "available_when": {
          "output_format": [
            "gif"
          ]
        },
        "default": 200,
        "description": "GIF 每一帧停留的时间，单位毫秒，20–655350，默认 200；数值越小播放越快。",
        "label": {
          "en": "Frame duration (ms)",
          "zh": "每帧时长（毫秒）"
        },
        "max": 655350,
        "min": 20,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "images": {
        "affects_l2": false,
        "description": "上传图片作为参考",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 26214400,
        "max_items": 16,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "text-to-image",
        "description": "生成模式: text-to-image=纯文本生成图片 / image-edit=基于已有图片编辑 / multi-reference=基于多张参考图融合生成. 该模型支持的具体模式见下方可选值.",
        "enum": [
          "text-to-image",
          "image-edit",
          "multi-reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文本描述, AI 从零生成图片",
            "is_default": true,
            "label": "文生图",
            "label_en": "Text to image",
            "value": "text-to-image"
          },
          {
            "description": "上传 1 张待编辑图, AI 按提示词改写",
            "label": "图编辑",
            "label_en": "Image edit",
            "ref_max": 1,
            "value": "image-edit"
          },
          {
            "label": "多图融合",
            "label_en": "Multi-image blend",
            "value": "multi-reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "moderation": {
        "affects_l2": false,
        "default": "low",
        "description": "宽松：减少对合规内容的误拦截（默认）；标准：使用模型默认审核强度。",
        "enum": [
          "low",
          "auto"
        ],
        "label": {
          "en": "Moderation",
          "zh": "内容审核"
        },
        "options": [
          {
            "description": "减少误拦截（默认）",
            "is_default": true,
            "label": "宽松",
            "label_en": "Relaxed",
            "value": "low"
          },
          {
            "description": "模型默认审核强度",
            "label": "标准",
            "label_en": "Standard",
            "value": "auto"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "output_format": {
        "affects_l2": false,
        "default": "jpeg",
        "description": "PNG 无损，文件较大；JPEG 体积小，适合分享与快速加载；GIF 为循环动图；SVG 为矢量图，可任意缩放不失真。",
        "enum": [
          "png",
          "jpeg",
          "gif",
          "svg"
        ],
        "label": {
          "en": "Output format",
          "zh": "输出格式"
        },
        "options": [
          {
            "description": "无损，体积大",
            "label": "PNG",
            "value": "png"
          },
          {
            "description": "有损，体积小",
            "is_default": true,
            "label": "JPEG",
            "value": "jpeg"
          },
          {
            "description": "循环动图，尺寸由帧数决定，不支持选比例和分辨率",
            "label": "GIF 动图",
            "label_en": "Animated GIF",
            "lane_coverage": {
              "supported": 4,
              "total": 8
            },
            "value": "gif"
          },
          {
            "description": "矢量图，可任意缩放不失真，不支持选比例、分辨率和画质",
            "label": "SVG 矢量图",
            "label_en": "SVG vector graphic",
            "lane_coverage": {
              "supported": 4,
              "total": 8
            },
            "value": "svg"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "available_when": {
          "output_format": [
            "png",
            "jpeg"
          ]
        },
        "default": "low",
        "description": "生成图片的质量。档位越高细节越好、价格越高。",
        "enum": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "label": {
          "en": "Image quality",
          "zh": "图片质量"
        },
        "options": [
          {
            "description": "成本最低",
            "is_default": true,
            "label": "低",
            "label_en": "Low",
            "lane_coverage": {
              "supported": 6,
              "total": 8
            },
            "value": "low"
          },
          {
            "description": "均衡",
            "label": "中",
            "label_en": "Medium",
            "lane_coverage": {
              "supported": 7,
              "total": 8
            },
            "value": "medium"
          },
          {
            "description": "细节与质感更好",
            "label": "高",
            "label_en": "High",
            "lane_coverage": {
              "supported": 7,
              "total": 8
            },
            "value": "high"
          },
          {
            "description": "生成更精细、出图更慢，价格明显更高",
            "label": "超高",
            "label_en": "Ultra",
            "lane_coverage": {
              "supported": 3,
              "total": 8
            },
            "value": "xhigh"
          },
          {
            "description": "生成最精细、出图最慢，价格最高",
            "label": "极致",
            "label_en": "Extreme",
            "lane_coverage": {
              "supported": 3,
              "total": 8
            },
            "value": "max"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "resolution": {
        "affects_l2": true,
        "available_when": {
          "output_format": [
            "png",
            "jpeg"
          ]
        },
        "default": "1K",
        "description": "图片清晰度。部分比例只能选部分分辨率。",
        "enum": [
          "1K",
          "2K",
          "4K"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "description": "约1024像素，生成速度快",
            "is_default": true,
            "label": "1K 标清",
            "label_en": "1K SD",
            "value": "1K"
          },
          {
            "description": "约2048像素，画质清晰",
            "label": "2K 高清",
            "label_en": "2K HD",
            "value": "2K"
          },
          {
            "description": "约2880-3840像素，超高清",
            "label": "4K 超清",
            "label_en": "4K Ultra HD",
            "value": "4K"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      }
    }
  },
  {
    "model": "gemini-nano-banana-2.1-image",
    "publicId": "gm-nb-2.1-image",
    "name": "GM NB 2.1 Image",
    "type": "image",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "1:1",
        "description": "图片的宽高比例",
        "enum": [
          "1:1",
          "2:3",
          "3:2",
          "3:4",
          "4:3",
          "4:5",
          "5:4",
          "9:16",
          "16:9",
          "21:9",
          "1:4",
          "4:1",
          "8:1"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "图片比例"
        },
        "options": [
          {
            "description": "1024x1024 / 2048x2048 / 4096x4096",
            "is_default": true,
            "label": "1:1 正方形",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "848x1264 / 1696x2528 / 3392x5056",
            "label": "2:3 竖版",
            "label_en": "2:3 Portrait",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "2:3"
          },
          {
            "description": "1264x848 / 2528x1696 / 5056x3392",
            "label": "3:2 横版",
            "label_en": "3:2 Landscape",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "3:2"
          },
          {
            "description": "896x1200 / 1792x2400 / 3584x4800",
            "label": "3:4 竖版",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "description": "1200x896 / 2400x1792 / 4800x3584",
            "label": "4:3 横版",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          },
          {
            "description": "928x1152 / 1856x2304 / 3712x4608",
            "label": "4:5 竖版",
            "label_en": "4:5 Portrait",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "4:5"
          },
          {
            "description": "1152x928 / 2304x1856 / 4608x3712",
            "label": "5:4 横版",
            "label_en": "5:4 Landscape",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "5:4"
          },
          {
            "description": "768x1376 / 1536x2752 / 3072x5504",
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "1376x768 / 2752x1536 / 5504x3072",
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "1584x672 / 3168x1344 / 6336x2688",
            "label": "21:9 超宽屏",
            "label_en": "21:9 Ultrawide",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "21:9"
          },
          {
            "description": "1K 实测 512x2064",
            "label": "1:4 超竖版",
            "label_en": "1:4 Extra tall",
            "lane_coverage": {
              "supported": 3,
              "total": 6
            },
            "value": "1:4"
          },
          {
            "description": "1K 实测 2064x512",
            "label": "4:1 超横版",
            "label_en": "4:1 Extra wide",
            "lane_coverage": {
              "supported": 3,
              "total": 6
            },
            "value": "4:1"
          },
          {
            "description": "1K 实测 2928x352",
            "label": "8:1 极横版",
            "label_en": "8:1 Ultra wide",
            "lane_coverage": {
              "supported": 3,
              "total": 6
            },
            "value": "8:1"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的图片数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "images": {
        "affects_l2": false,
        "description": "上传1-14张图片作为参考",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 10485760,
        "max_items": 14,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "text-to-image",
        "description": "生成模式: text-to-image=纯文本生成图片 / image-edit=基于已有图片编辑 / multi-reference=基于多张参考图融合生成. 该模型支持的具体模式见下方可选值.",
        "enum": [
          "text-to-image",
          "image-edit",
          "multi-reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文本描述, AI 从零生成图片",
            "is_default": true,
            "label": "文生图",
            "label_en": "Text to image",
            "value": "text-to-image"
          },
          {
            "description": "上传 1 张待编辑图, AI 按提示词改写",
            "label": "图编辑",
            "label_en": "Image edit",
            "ref_max": 1,
            "value": "image-edit"
          },
          {
            "description": "上传多张参考图, AI 融合主体/风格生成",
            "label": "多图融合",
            "label_en": "Multi-image blend",
            "value": "multi-reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "size": {
        "affects_l2": true,
        "default": "1K",
        "description": "图片清晰度",
        "enum": [
          "1K",
          "2K",
          "4K"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "description": "约1024像素，生成速度快",
            "is_default": true,
            "label": "1K 标清",
            "label_en": "1K SD",
            "value": "1K"
          },
          {
            "description": "约2048像素，画质清晰",
            "label": "2K 高清",
            "label_en": "2K HD",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "2K"
          },
          {
            "description": "约4096像素，超高画质",
            "label": "4K 超清",
            "label_en": "4K Ultra HD",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "4K"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "dropdown"
      }
    }
  },
  {
    "model": "seedance-2-5-special",
    "publicId": "seedance-2-5-special",
    "name": "Seedance 2.5 · 特价按次",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "9:16",
        "enum": [
          "9:16",
          "16:9",
          "1:1",
          "4:3",
          "3:4",
          "21:9"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "适合短视频平台",
            "is_default": true,
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合电脑、电视",
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 11,
              "total": 13
            },
            "value": "1:1"
          },
          {
            "available_when": {
              "mode": [
                "reference",
                "text-to-video"
              ]
            },
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 9,
              "total": 13
            },
            "value": "4:3"
          },
          {
            "available_when": {
              "mode": [
                "reference",
                "text-to-video"
              ]
            },
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 9,
              "total": 13
            },
            "value": "3:4"
          },
          {
            "description": "电影宽银幕",
            "label": "宽幅 21:9",
            "label_en": "21:9 Ultrawide",
            "lane_coverage": {
              "supported": 9,
              "total": 13
            },
            "value": "21:9"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "accept_formats": [
          "mp3",
          "wav"
        ],
        "affects_l2": false,
        "description": "参考音频 (≤10 个, 单个 2~15 秒且总时长 ≤15 秒, mp3/wav — 其它格式自动转码; 须同时带参考图)。prompt 用 @音频1~@音频N 引用。",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 12,
          "total": 13
        },
        "max_bytes": 15728640,
        "max_combined_items": 50,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 0,
          "reference": 10,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 5,
          "标准": 10
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "required": false,
        "requires_visual_reference": true,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "30",
        "description": "30 秒一口价。一条多模态素材融合。",
        "enum": [
          "30"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "特价一口价固定 30 秒（一条多模态素材融合）",
            "is_default": true,
            "label": "30秒（特价一口价）",
            "label_en": "30s (special flat price)",
            "value": "30"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考图片 (≤30 张, 人物形象/场景/画风/构图, 单张 ≤30MB). prompt 用 @图片1~@图片30 引用. 首帧图生走 mode=first-frame.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 31457280,
        "max_combined_items": 50,
        "max_edge_px": 6000,
        "max_items": 30,
        "max_items_by_mode": {
          "first-frame": 20,
          "reference": 30,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 10,
          "标准": 30
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 / first-frame=首帧图生视频 (视频从这张图开始, 锁人物) / reference=参考生 (多张参考图融合人物 / 场景 / 画风).",
        "enum": [
          "reference",
          "first-frame",
          "text-to-video"
        ],
        "enum_values_by_quality": {
          "flash": [
            "reference",
            "text-to-video"
          ],
          "标准": [
            "first-frame",
            "reference",
            "text-to-video"
          ]
        },
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "多张参考图融合人物 / 场景 / 画风",
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "视频从这张图开始, 锁住人物/构图",
            "is_default": true,
            "label": "首帧生视频",
            "label_en": "First frame to video",
            "lane_coverage": {
              "supported": 1,
              "total": 13
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "纯 prompt",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 10,
              "total": 13
            },
            "value": "text-to-video"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "标准",
        "description": "标准：常规出片；Flash：更快更省的新型号，支持的清晰度与参考素材上限以界面按档位显示的为准。",
        "enum": [
          "标准",
          "flash"
        ],
        "enum_values_by_quality": {
          "flash": [
            "flash"
          ],
          "标准": [
            "标准"
          ]
        },
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "description": "常规出片",
            "is_default": true,
            "label": "标准",
            "label_en": "Standard",
            "lane_coverage": {
              "supported": 10,
              "total": 13
            },
            "value": "标准"
          },
          {
            "available_when": {
              "mode": [
                "reference",
                "text-to-video"
              ]
            },
            "description": "更快更省",
            "label": "Flash",
            "lane_coverage": {
              "supported": 3,
              "total": 13
            },
            "value": "flash"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "default": "720p",
        "description": "480P 经济 / 720P 高清（各档价格不同）。",
        "enum": [
          "480p",
          "720p",
          "1080p"
        ],
        "enum_values_by_quality": {
          "flash": [
            "480p",
            "720p"
          ],
          "标准": [
            "1080p",
            "480p",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "available_when": {
              "mode": [
                "reference",
                "text-to-video"
              ]
            },
            "description": "30 秒一口价，最省",
            "label": "480P 经济",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 2,
              "total": 13
            },
            "value": "480p"
          },
          {
            "description": "30 秒一口价",
            "is_default": true,
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 12,
              "total": 13
            },
            "value": "720p"
          },
          {
            "available_when": {
              "mode": [
                "reference",
                "text-to-video"
              ]
            },
            "description": "30 秒一口价",
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "lane_coverage": {
              "supported": 1,
              "total": 13
            },
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "accept_formats": [
          "mp4",
          "mov"
        ],
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考视频 (≤10 段, 单段 ≤20MB, 总时长 ≤30 秒, mp4/mov)，用于参考镜头运动 / 动作 / 场景。prompt 用 @视频1~@视频N 引用。",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 6,
          "total": 13
        },
        "max_bytes": 20971520,
        "max_combined_items": 50,
        "max_edge_px": 6000,
        "max_fps": 59.94,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 0,
          "reference": 10,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 5,
          "标准": 10
        },
        "max_pixels": 8295044,
        "max_total_duration_sec": 30,
        "min_duration_sec": 2,
        "min_edge_px": 300,
        "min_fps": 24,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "seedance-2-5-promo",
    "publicId": "seedance-2-5-promo",
    "name": "Seedance 2.5 · 特价按秒",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "description": "文生视频时生效；图生视频时画面比例跟随参考图。",
        "enum": [
          "16:9",
          "9:16",
          "21:9",
          "3:4",
          "1:1",
          "4:3"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "宽屏, 适合电脑/电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "电影感宽银幕",
            "label": "超宽 21:9",
            "label_en": "21:9 Ultrawide",
            "lane_coverage": {
              "supported": 13,
              "total": 23
            },
            "value": "21:9"
          },
          {
            "label": "3:4 竖",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "3:4"
          },
          {
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 16,
              "total": 23
            },
            "value": "1:1"
          },
          {
            "label": "4:3 横",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 15,
              "total": 23
            },
            "value": "4:3"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "accept_formats": [
          "mp3",
          "wav"
        ],
        "affects_l2": false,
        "description": "参考音频 (≤10 个, 单个 2~15 秒且总时长 ≤15 秒, mp3/wav — 其它格式自动转码)。可配图使用。prompt 用 @音频1~@音频N 引用。",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 21,
          "total": 23
        },
        "max_bytes": 52428800,
        "max_combined_items": 50,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 0,
          "reference": 10,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 5,
          "标准": 10
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "5",
        "description": "4~30 秒可选，按秒计费（时长越长价越高）。",
        "enum": [
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30",
          "12",
          "4"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "推荐",
            "is_default": true,
            "label": "5秒",
            "label_en": "5s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "11"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "19"
          },
          {
            "description": "长视频",
            "label": "20秒",
            "label_en": "20s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "20"
          },
          {
            "label": "21秒",
            "label_en": "21s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "21"
          },
          {
            "label": "22秒",
            "label_en": "22s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "22"
          },
          {
            "label": "23秒",
            "label_en": "23s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "23"
          },
          {
            "label": "24秒",
            "label_en": "24s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "24"
          },
          {
            "description": "长视频",
            "label": "25秒",
            "label_en": "25s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "25"
          },
          {
            "label": "26秒",
            "label_en": "26s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "26"
          },
          {
            "label": "27秒",
            "label_en": "27s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "27"
          },
          {
            "label": "28秒",
            "label_en": "28s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "28"
          },
          {
            "description": "长视频",
            "label": "29秒",
            "label_en": "29s",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "29"
          },
          {
            "description": "最长",
            "label": "30秒",
            "label_en": "30s",
            "lane_coverage": {
              "supported": 22,
              "total": 23
            },
            "value": "30"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 16,
              "total": 23
            },
            "value": "12"
          },
          {
            "description": "最省",
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 13,
              "total": 23
            },
            "value": "4"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "图生视频 / 多模态参考用 (≤30 张, 单张建议 ≤20MB, 推荐 JPG/PNG/WEBP)。纯文生留空。prompt 用 @图片1~@图片N 引用。单图时画面比例跟随该图。链接需公网可直接访问, 避免防盗链/登录态/短期签名。",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 20971520,
        "max_combined_items": 50,
        "max_edge_px": 6000,
        "max_items": 30,
        "max_items_by_mode": {
          "first-frame": 30,
          "reference": 30,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 10,
          "标准": 30
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 (只写描述) / first-frame=图生视频 (1 张图作首帧) / reference=多模态参考 (多图 + 音频 + 视频融合)。",
        "enum": [
          "text-to-video",
          "first-frame",
          "reference"
        ],
        "enum_values_by_quality": {
          "flash": [
            "reference",
            "text-to-video"
          ],
          "标准": [
            "first-frame",
            "reference",
            "text-to-video"
          ]
        },
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "只写描述, 无需上传",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "text-to-video"
          },
          {
            "description": "上传 1 张参考图作首帧",
            "is_default": true,
            "label": "图生视频",
            "label_en": "Image to video",
            "lane_coverage": {
              "supported": 8,
              "total": 23
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "多图 + 参考音频融合生成",
            "label": "多模态参考",
            "label_en": "Multimodal reference",
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "标准",
        "description": "标准：常规出片；Flash：更快更省的新型号，支持的清晰度与参考素材上限以界面按档位显示的为准。",
        "enum": [
          "标准",
          "flash"
        ],
        "enum_values_by_quality": {
          "flash": [
            "flash"
          ],
          "标准": [
            "标准"
          ]
        },
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "description": "常规出片",
            "is_default": true,
            "label": "标准",
            "label_en": "Standard",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "标准"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "description": "更快更省",
            "label": "Flash",
            "lane_coverage": {
              "supported": 2,
              "total": 23
            },
            "value": "flash"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "480p",
        "description": "480P / 720P / 1080P / 4K 可选（480P 最省）。",
        "enum": [
          "480p",
          "720p",
          "1080p",
          "4k"
        ],
        "enum_values_by_quality": {
          "flash": [
            "480p",
            "720p"
          ],
          "标准": [
            "1080p",
            "480p",
            "4k",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "最省",
            "is_default": true,
            "label": "480P 经济",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "480p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "720p"
          },
          {
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "lane_coverage": {
              "supported": 5,
              "total": 23
            },
            "value": "1080p"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "description": "高清重绘",
            "label": "4K 极清",
            "label_en": "4K Ultra HD",
            "lane_coverage": {
              "supported": 2,
              "total": 23
            },
            "value": "4k"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "accept_formats": [
          "mp4",
          "mov"
        ],
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考视频 (≤10 段, 总时长 ≤15 秒, 总大小建议 ≤200MB)，用于参考镜头运动 / 动作 / 风格。prompt 用 @视频1~@视频N 引用。链接需公网可直接访问。",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 11,
          "total": 23
        },
        "max_bytes": 52428800,
        "max_combined_items": 50,
        "max_edge_px": 6000,
        "max_fps": 59.94,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 0,
          "reference": 10,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 5,
          "标准": 10
        },
        "max_pixels": 8295044,
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "min_edge_px": 300,
        "min_fps": 24,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "seedance-2-5",
    "publicId": "seedance-2-5",
    "name": "Seedance 2.5 · 官方直连",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "reference"
          ]
        },
        "default": "16:9",
        "description": "文生视频时生效；首帧/首尾帧模式下画面比例由首帧图决定，本项不显示。",
        "enum": [
          "16:9",
          "9:16",
          "21:9",
          "3:4",
          "1:1",
          "4:3"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "宽屏, 适合电脑/电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "电影感宽银幕",
            "label": "超宽 21:9",
            "label_en": "21:9 Ultrawide",
            "value": "21:9"
          },
          {
            "label": "3:4 竖",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "accept_formats": [
          "mp3",
          "wav"
        ],
        "affects_l2": false,
        "description": "参考音频 (≤10 个, 单个 2~30 秒)。可配图使用, 也可只传音频做纯音频驱动。prompt 用 @音频1~@音频N 引用。",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 17,
          "total": 18
        },
        "max_bytes": 52428800,
        "max_items": 10,
        "max_items_by_mode": {
          "edit": 10,
          "extend": 10,
          "first-frame": 0,
          "first-last": 0,
          "reference": 10,
          "text-to-video": 0
        },
        "max_total_duration_sec": 30,
        "min_duration_sec": 1.8,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "draft": {
        "affects_l2": true,
        "available_when": {
          "mode": [
            "text-to-video",
            "reference",
            "first-frame",
            "first-last"
          ]
        },
        "description": "先用 480P 出一条样片，确认画面、镜头和动作是否符合预期，满意后在结果上点「生成正式版」出 1080P 成片（沿用样片的提示词、素材、时长和比例）。样片和正式版分开计费；样片 7 天内可转正式版。仅部分线路支持。API：生成正式版时再调用本模型，params 只传 draft_task_id=样片任务号。",
        "label": {
          "en": "Draft mode",
          "zh": "样片模式"
        },
        "required": false,
        "type": "bool",
        "ui_widget": "switch"
      },
      "duration": {
        "affects_l2": true,
        "default": "5",
        "description": "4~30 秒可选，按秒计费（时长越长价越高）。⚠ 计费秒数 = **输出秒 + 参考视频总秒**（传了参考视频就一起计，见 videos 参数）。⚠ mode=edit 时本参数**不起作用**：输出时长跟随原视频，计费也按原视频时长算。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "最省",
            "label": "4秒",
            "label_en": "4s",
            "value": "4"
          },
          {
            "description": "推荐",
            "is_default": true,
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "value": "19"
          },
          {
            "description": "长视频",
            "label": "20秒",
            "label_en": "20s",
            "value": "20"
          },
          {
            "label": "21秒",
            "label_en": "21s",
            "value": "21"
          },
          {
            "label": "22秒",
            "label_en": "22s",
            "value": "22"
          },
          {
            "label": "23秒",
            "label_en": "23s",
            "value": "23"
          },
          {
            "label": "24秒",
            "label_en": "24s",
            "value": "24"
          },
          {
            "description": "长视频",
            "label": "25秒",
            "label_en": "25s",
            "value": "25"
          },
          {
            "label": "26秒",
            "label_en": "26s",
            "value": "26"
          },
          {
            "label": "27秒",
            "label_en": "27s",
            "value": "27"
          },
          {
            "label": "28秒",
            "label_en": "28s",
            "value": "28"
          },
          {
            "description": "长视频",
            "label": "29秒",
            "label_en": "29s",
            "value": "29"
          },
          {
            "description": "最长",
            "label": "30秒",
            "label_en": "30s",
            "value": "30"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "图生视频 / 多模态参考用 (≤30 张)。纯文生留空。prompt 用 @图片1~@图片N 引用。单图时画面比例跟随该图。",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 5242880,
        "max_edge_px": 6000,
        "max_items": 30,
        "max_items_by_mode": {
          "edit": 30,
          "extend": 30,
          "first-frame": 30,
          "first-last": 30,
          "reference": 30,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 10,
          "标准": 30
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 (只写描述) / first-frame=图生视频 (1 张图作首帧) / reference=多模态参考 (多图 + 音频融合) / edit=视频编辑 (必传参考视频, 用文字说要改什么; **输出时长跟随原视频, duration 不起作用也不计入计费**) / extend=视频延长 (必传 1 段参考视频, 从最后一帧接着往后演进; **duration 是新增部分**, 交付 = 原视频 + 新增, 上传的原视频另计费)。⚠ edit/extend 仅部分厂商支持, 且两者都必须上传参考视频 —— 未传时按普通生成处理。⚠ 首帧 / 首尾帧比「多模态参考」贵: 厂商对**不带参考视频**的请求按更贵一档计价, 而这两个模式厂商禁止混用参考媒体、拿不到便宜档 ⇒ 同参数下总价约为该档的 **1.5 倍** (实测 1.47×)。只是想让图影响画面 → 用「多模态参考」更省; 需要画面**从这张图开始动** → 首帧才值这个价。",
        "enum": [
          "text-to-video",
          "first-frame",
          "reference",
          "first-last",
          "edit",
          "extend"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "只写描述, 无需上传",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "上传 1 张参考图作首帧 (⚠ 约为「多模态参考」1.5 倍价)",
            "is_default": true,
            "label": "图生视频",
            "label_en": "Image to video",
            "lane_coverage": {
              "supported": 14,
              "total": 18
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "多图 + 参考音频融合生成",
            "label": "多模态参考",
            "label_en": "Multimodal reference",
            "value": "reference"
          },
          {
            "description": "首+尾图控制过渡 (⚠ 约为「多模态参考」1.5 倍价)",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 11,
              "total": 18
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "上传视频 + 用文字描述要改什么 (改颜色/换元素/改风格), 时长跟随原视频",
            "label": "视频编辑",
            "label_en": "Video edit",
            "lane_coverage": {
              "supported": 11,
              "total": 18
            },
            "ref_min_videos": 1,
            "value": "edit"
          },
          {
            "description": "上传 1 段视频, 从最后一帧接着往后拍; 时长选的是**新增部分**, 成片 = 原视频 + 新增 (原视频另计费)",
            "label": "视频延长",
            "label_en": "Video extend",
            "lane_coverage": {
              "supported": 10,
              "total": 18
            },
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "标准",
        "description": "标准：常规出片；Flash：更快更省的新型号（仅 720P，不支持样片模式），支持的清晰度与参考素材上限以界面按档位显示的为准。",
        "enum": [
          "标准",
          "flash"
        ],
        "enum_values_by_quality": {
          "flash": [
            "flash"
          ],
          "标准": [
            "标准"
          ]
        },
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "description": "常规出片",
            "is_default": true,
            "label": "标准",
            "label_en": "Standard",
            "lane_coverage": {
              "supported": 15,
              "total": 18
            },
            "value": "标准"
          },
          {
            "description": "更快更省",
            "label": "Flash",
            "lane_coverage": {
              "supported": 3,
              "total": 18
            },
            "value": "flash"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "480p",
        "description": "480P / 720P / 1080P 可选，清晰度越高价越高（480P 最省）。",
        "enum": [
          "480p",
          "720p",
          "1080p"
        ],
        "enum_values_by_quality": {
          "flash": [
            "480p",
            "720p"
          ],
          "标准": [
            "1080p",
            "480p",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "半价, 最省",
            "is_default": true,
            "label": "480P 经济",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 13,
              "total": 18
            },
            "value": "480p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "value": "720p"
          },
          {
            "description": "最贵档",
            "label": "1080P 全高清",
            "label_en": "1080p Full HD",
            "lane_coverage": {
              "supported": 11,
              "total": 18
            },
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "return_last_frame": {
        "affects_l2": false,
        "description": "额外返回成片最后一帧的图片，方便把它当作下一段的首帧接着往下拍（接镜/续写）。不额外收费。部分线路不提供。",
        "label": {
          "en": "Also output last frame",
          "zh": "同时输出末帧图"
        },
        "required": false,
        "type": "bool",
        "ui_widget": "switch"
      },
      "videos": {
        "accept_formats": [
          "mp4",
          "mov"
        ],
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考视频 (≤10 个, 单条 1.8~30 秒 —— 视频编辑模式要求 ≥4 秒, 总时长 ≤30 秒, 仅部分厂商开放)。传视频后按「视频总秒+输出秒」计费。prompt 用 @视频1~@视频N 引用。",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 16,
          "total": 18
        },
        "max_bytes": 209715200,
        "max_edge_px": 6000,
        "max_fps": 59.94,
        "max_items": 10,
        "max_items_by_mode": {
          "edit": 10,
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "reference": 10,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 5,
          "标准": 10
        },
        "max_pixels": 8295044,
        "max_total_duration_sec": 30,
        "min_duration_sec": 1.8,
        "min_duration_sec_by_mode": {
          "edit": 4
        },
        "min_edge_px": 300,
        "min_fps": 24,
        "min_pixels": 409600,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "seedance-2-0-special",
    "publicId": "seedance-2-0-special",
    "name": "Seedance 2.0 · 特价按次",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "9:16",
        "enum": [
          "9:16",
          "16:9",
          "21:9",
          "1:1",
          "4:3",
          "3:4"
        ],
        "enum_values_by_quality": {
          "快速": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16"
          ],
          "标准": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16"
          ],
          "高清": [
            "16:9",
            "21:9",
            "9:16"
          ]
        },
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "适合短视频平台",
            "is_default": true,
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "lane_coverage": {
              "supported": 24,
              "total": 25
            },
            "value": "9:16"
          },
          {
            "description": "适合电脑、电视",
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "电影宽银幕",
            "label": "宽幅 21:9",
            "label_en": "21:9 Ultrawide",
            "lane_coverage": {
              "supported": 6,
              "total": 25
            },
            "value": "21:9"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 8,
              "total": 25
            },
            "value": "1:1"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 5,
              "total": 25
            },
            "value": "4:3"
          },
          {
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 6,
              "total": 25
            },
            "value": "3:4"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "affects_l2": false,
        "combined_duration_budget": true,
        "description": "参考音频 (≤3 个, 合计 ≤15s, 单段 ≤15MB, 用于 BGM/节拍/配音; 不能单独用, 需配 ≥1 图或视频). prompt 用 @音频1~@音频3 引用.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 11,
          "total": 25
        },
        "max_bytes": 15728640,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 1.8,
        "required": false,
        "requires_visual_reference": true,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "15",
        "description": "视频固定 15 秒一口价（一条多模态素材融合）。",
        "enum": [
          "15"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "特价一口价固定 15 秒（一条多模态素材融合）",
            "is_default": true,
            "label": "15秒（特价一口价）",
            "label_en": "15s (special flat price)",
            "value": "15"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考图片 (≤9 张, 人物形象/场景/画风/构图). prompt 用 @图片1~@图片9 引用. 首/尾帧另走 mode=first-frame / first-last (本模型两厂均真支持首尾帧, ¥真打抽帧实证).",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 5242880,
        "max_edge_px": 6000,
        "max_items": 9,
        "max_items_by_mode": {
          "first-frame": 9,
          "first-last": 9,
          "reference": 9,
          "text-to-video": 0
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 / first-frame=首帧图生视频 (视频从这张图开始, 锁人物) / first-last=首尾帧 (给起止两张图, 中间自动过渡) / reference=参考生 (图/视频/音频多模态素材融合).",
        "enum": [
          "reference",
          "first-frame",
          "first-last",
          "text-to-video"
        ],
        "enum_values_by_quality": {
          "快速": [
            "first-frame",
            "first-last",
            "reference",
            "text-to-video"
          ],
          "标准": [
            "first-frame",
            "first-last",
            "reference",
            "text-to-video"
          ],
          "高清": [
            "first-last",
            "reference",
            "text-to-video"
          ]
        },
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "图/视频/音频多模态素材融合",
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "视频从这张图开始, 锁住人物/构图",
            "is_default": true,
            "label": "首帧生视频",
            "label_en": "First frame to video",
            "lane_coverage": {
              "supported": 4,
              "total": 25
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "给起止两张图, 中间自动过渡",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 2,
              "total": 25
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "纯 prompt",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 10,
              "total": 25
            },
            "value": "text-to-video"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "标准",
        "description": "版本档（跟官方直连 doubao 统一命名 标准/Fast/Mini）：标准=官方满血·真人脸直接过·约100%成功(真人短剧首选) / Fast=不卡真人·出片更快(赶时间) / Mini=性价比最高·稳定支持人脸(普通漫剧/电商推荐，默认最省)。",
        "enum": [
          "高清",
          "快速",
          "标准"
        ],
        "enum_values_by_quality": {
          "快速": [
            "快速",
            "标准",
            "高清"
          ],
          "标准": [
            "快速",
            "标准"
          ],
          "高清": [
            "快速",
            "高清"
          ]
        },
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "available_when": {
              "mode": [
                "reference",
                "first-last",
                "text-to-video"
              ]
            },
            "description": "官方满血·真人脸直接过·不卡脸·约100%成功（真人短剧首选）",
            "label": "官方满血",
            "label_en": "Full version",
            "lane_coverage": {
              "supported": 10,
              "total": 25
            },
            "value": "高清"
          },
          {
            "description": "不卡真人·出片更快·比满血略省（赶时间的真人短剧）",
            "label": "Fast",
            "lane_coverage": {
              "supported": 10,
              "total": 25
            },
            "value": "快速"
          },
          {
            "description": "稳定支持人脸·不卡脸·性价比最高（普通漫剧/电商推荐，默认最省）",
            "is_default": true,
            "label": "Mini",
            "lane_coverage": {
              "supported": 7,
              "total": 25
            },
            "value": "标准"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "default": "720p",
        "description": "视频清晰度（480P 省费 / 720P 高清）。",
        "enum": [
          "720p",
          "480p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "is_default": true,
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 18,
              "total": 25
            },
            "value": "720p"
          },
          {
            "available_when": {
              "mode": [
                "reference",
                "first-frame",
                "text-to-video"
              ]
            },
            "description": "更省更快",
            "label": "480P 省费",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 8,
              "total": 25
            },
            "value": "480p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "combined_duration_budget": true,
        "description": "参考视频 (≤3 段, 合计 ≤15s, 单段 2-15s, 480-720p, 帧率 24-59.94fps 超出自动适配, 用于动作复刻/运镜/镜头节奏). prompt 用 @视频1~@视频3 引用.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 8,
          "total": 25
        },
        "max_bytes": 52428800,
        "max_edge_px": 1280,
        "max_fps": 59.94,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "min_edge_px": 300,
        "min_fps": 24,
        "min_pixels": 409600,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "seedance-2-0-promo",
    "publicId": "seedance-2-0-promo",
    "name": "Seedance 2.0 · 特价按秒",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "9:16",
        "enum": [
          "9:16",
          "16:9",
          "1:1",
          "4:3",
          "3:4",
          "21:9",
          "adaptive"
        ],
        "enum_values_by_quality": {
          "fast": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16",
            "adaptive"
          ],
          "mini": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16",
            "adaptive"
          ],
          "标准": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16"
          ]
        },
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "适合短视频平台",
            "is_default": true,
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合电脑、电视",
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "1:1"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 13,
              "total": 23
            },
            "value": "4:3"
          },
          {
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 13,
              "total": 23
            },
            "value": "3:4"
          },
          {
            "description": "电影宽银幕",
            "label": "宽幅 21:9",
            "label_en": "21:9 Ultrawide",
            "lane_coverage": {
              "supported": 10,
              "total": 23
            },
            "value": "21:9"
          },
          {
            "description": "输出比例与参考图一致 (需上传参考图)",
            "label": "跟随参考图",
            "label_en": "Adaptive (follows reference image)",
            "lane_coverage": {
              "supported": 6,
              "total": 23
            },
            "value": "adaptive"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "accept_formats": [
          "mp3",
          "wav"
        ],
        "affects_l2": false,
        "combined_duration_budget": true,
        "description": "参考音频 (≤3 个, 合计 ≤15s, mp3/wav — 其它格式自动转码, 用于 BGM/配音; 不能单独用, 需配 ≥1 图或视频). prompt 用 @音频1~@音频3 引用.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 18,
          "total": 23
        },
        "max_combined_items": 15,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 1.8,
        "required": false,
        "requires_visual_reference": true,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "4",
        "description": "视频时长最长 15 秒（部分时长仅部分线路支持；按秒计费，越长消耗越多）。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "12",
          "15",
          "11",
          "13",
          "14"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 13,
              "total": 23
            },
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "10"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "12"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "15"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "11"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "lane_coverage": {
              "supported": 14,
              "total": 23
            },
            "value": "14"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考图片 (≤9 张, 人物形象/场景/首尾帧/画风/构图). prompt 用 @图片1~@图片9 引用.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 5242880,
        "max_combined_items": 15,
        "max_edge_px": 6000,
        "max_items": 9,
        "max_items_by_mode": {
          "first-frame": 9,
          "first-last": 9,
          "reference": 9,
          "text-to-video": 0
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "reference",
        "description": "reference=参考生 (图/视频/音频多模态素材融合) / first-last=首尾帧 (首+尾图控制) / text-to-video=纯文生 / first-frame=首帧图生.⚠ 官方直连线路对**带参考视频**的请求按便宜一档单价计 (参考视频秒数另计入时长); 首帧 / 首尾帧厂商禁止混用参考媒体、拿不到便宜档, 按不带参考视频的单价收 (该线路同档同时长单价约为便宜档的 1.6–1.7 倍)。",
        "enum": [
          "reference",
          "first-last",
          "text-to-video",
          "first-frame"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "图/视频/音频多模态素材融合",
            "is_default": true,
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "首+尾图控制",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 8,
              "total": 23
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "纯文字直接生成",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 21,
              "total": 23
            },
            "value": "text-to-video"
          },
          {
            "description": "单图作首帧",
            "label": "图生视频",
            "label_en": "Image to video",
            "lane_coverage": {
              "supported": 11,
              "total": 23
            },
            "ref_min": 1,
            "value": "first-frame"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "mini",
        "description": "版本档（跟特价按次统一 标准/Fast/Mini）：标准=满血最清晰 / Fast=出片更快略省 / Mini=最省（默认）。",
        "enum": [
          "标准",
          "fast",
          "mini"
        ],
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "description": "满血最清晰",
            "label": "标准",
            "label_en": "Standard",
            "lane_coverage": {
              "supported": 11,
              "total": 23
            },
            "value": "标准"
          },
          {
            "description": "出片更快、略省",
            "label": "Fast",
            "lane_coverage": {
              "supported": 13,
              "total": 23
            },
            "value": "fast"
          },
          {
            "description": "最省（默认）",
            "is_default": true,
            "label": "Mini",
            "lane_coverage": {
              "supported": 12,
              "total": 23
            },
            "value": "mini"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "default": "480p",
        "description": "视频清晰度（清晰度越高消耗越多）。480P 最省。",
        "enum": [
          "480p",
          "720p",
          "1080p",
          "4k"
        ],
        "enum_values_by_quality": {
          "fast": [
            "480p",
            "720p"
          ],
          "mini": [
            "480p",
            "4k",
            "720p"
          ],
          "标准": [
            "1080p",
            "480p",
            "4k",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "最省，短片够用",
            "is_default": true,
            "label": "480P 省费",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 18,
              "total": 23
            },
            "value": "480p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 20,
              "total": 23
            },
            "value": "720p"
          },
          {
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "lane_coverage": {
              "supported": 2,
              "total": 23
            },
            "value": "1080p"
          },
          {
            "available_when": {
              "mode": [
                "reference",
                "text-to-video"
              ]
            },
            "description": "最清晰",
            "label": "4K 极清",
            "label_en": "4K Ultra HD",
            "lane_coverage": {
              "supported": 3,
              "total": 23
            },
            "value": "4k"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "accept_formats": [
          "mp4",
          "mov"
        ],
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "combined_duration_budget": true,
        "description": "参考视频 (≤3 段, 每段 ≥2s, 合计 ≤15s, 帧率 24-59.94fps 超出自动适配, 用于动作复刻/运镜). prompt 用 @视频1~@视频3 引用.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 17,
          "total": 23
        },
        "max_bytes": 52428800,
        "max_combined_items": 15,
        "max_edge_px": 1280,
        "max_fps": 59.94,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "min_edge_px": 300,
        "min_fps": 24,
        "min_pixels": 409600,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "seedance-2-0-official",
    "publicId": "seedance-2-0-official",
    "name": "Seedance 2.0 · 官方直连",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "21:9",
          "adaptive"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "宽屏, 适合电脑/电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 16,
              "total": 17
            },
            "value": "1:1"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 15,
              "total": 17
            },
            "value": "4:3"
          },
          {
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 15,
              "total": 17
            },
            "value": "3:4"
          },
          {
            "description": "电影宽银幕",
            "label": "超宽 21:9",
            "label_en": "21:9 Cinematic",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "21:9"
          },
          {
            "description": "输出比例与参考图一致 (需上传参考图)",
            "label": "跟随参考图",
            "label_en": "Adaptive (follows reference image)",
            "lane_coverage": {
              "supported": 11,
              "total": 17
            },
            "value": "adaptive"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "accept_formats": [
          "mp3",
          "wav"
        ],
        "affects_l2": false,
        "combined_duration_budget": true,
        "description": "参考音频 (≤3 个, 每段 ≥1.8s, 合计 ≤15s, mp3/wav, 其它格式自动转码, BGM/配音/口型参考). 全能参考模式需配 ≥1 张主图. prompt 用 @音频1~@音频3 引用.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "max_bytes": 52428800,
        "max_items": 3,
        "max_items_by_mode": {
          "edit": 3,
          "extend": 3,
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 1.8,
        "required": false,
        "requires_visual_reference": true,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "4",
        "description": "4~15 秒任选, 按秒计费 (时长越长价越高)。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "lane_coverage": {
              "supported": 15,
              "total": 17
            },
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "lane_coverage": {
              "supported": 16,
              "total": 17
            },
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "lane_coverage": {
              "supported": 14,
              "total": 17
            },
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "lane_coverage": {
              "supported": 16,
              "total": 17
            },
            "value": "15"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "图生视频 / 参考生 / 首尾帧用 (≤9 张). 纯文生留空. prompt 用 @图片1~@图片9 引用. 火山标准: 每边 300-6000px, 宽高比 0.4-2.5 (超出自动适配).",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 5242880,
        "max_edge_px": 6000,
        "max_items": 9,
        "max_items_by_mode": {
          "edit": 9,
          "extend": 9,
          "first-frame": 9,
          "first-last": 9,
          "reference": 9,
          "text-to-video": 0
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 (只写描述) / first-frame=首帧 (一张图定起始画面) / first-last=首尾帧 (首+尾图控制过渡) / reference=参考生 (多图多素材融合) / extend=视频延续 (接着一段片子往下拍, 交付 = 原视频 + 新增) / edit=视频编辑 (把片里的东西换成参考图里的)。⚠ 「视频延续」「视频编辑」必须上传参考视频, 且**参考视频的秒数会额外计入计费** (不足 3 秒按 3 秒算); 厂商对含参考视频的请求另有最低用量门槛 ⇒ 同样时长下总价高于纯文生。视频延续的时长是**新增部分**, 交付的成片 = 原视频 + 新增; 视频编辑的时长是成片输出时长。⚠ 首帧 / 首尾帧比「参考生」贵: 厂商对**不带参考视频**的请求按更贵一档计价, 而这两个模式厂商禁止混用参考媒体、拿不到便宜档 ⇒ 同参数下总价约为该档的 **1.5 倍** (实测 1.47×)。只是想让图影响画面 → 用「参考生」更省; 需要画面**从这张图开始动** → 首帧才值这个价。",
        "enum": [
          "text-to-video",
          "reference",
          "first-frame",
          "first-last",
          "edit",
          "extend"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "只写描述, 无需上传",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "多张图/多素材融合参考",
            "label": "参考生",
            "label_en": "Reference",
            "value": "reference"
          },
          {
            "description": "一张图定起始画面 (⚠ 约为「参考生」1.5 倍价)",
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "lane_coverage": {
              "supported": 16,
              "total": 17
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "首+尾图控制过渡 (⚠ 约为「参考生」1.5 倍价)",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 15,
              "total": 17
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "上传一段视频 + 参考图, 把片里的商品/角色换成图里的 (成片时长自动取最接近参考视频总时长的一档, 4–15 秒, 你选的时长不生效; 参考视频秒数另外计费)",
            "label": "视频编辑",
            "label_en": "Video edit (reference video + reference image)",
            "lane_coverage": {
              "supported": 8,
              "total": 17
            },
            "ref_min_videos": 1,
            "value": "edit"
          },
          {
            "description": "上传 1 段视频, 接着这段往下拍、保持运动与风格 (时长是新增部分, 成片 = 原视频 + 新增; 原视频秒额外计费)",
            "label": "视频延续",
            "label_en": "Video extend (continue from a clip)",
            "lane_coverage": {
              "supported": 9,
              "total": 17
            },
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "mini",
        "description": "标准=官方满血画质最好；Fast=出片更快、略省；Mini=最省。部分线路只提供满血档。",
        "enum": [
          "标准",
          "fast",
          "mini"
        ],
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "description": "满血最清晰",
            "label": "标准",
            "label_en": "Standard",
            "lane_coverage": {
              "supported": 12,
              "total": 17
            },
            "value": "标准"
          },
          {
            "description": "出片更快、略省（部分线路提供）",
            "label": "Fast",
            "lane_coverage": {
              "supported": 11,
              "total": 17
            },
            "value": "fast"
          },
          {
            "description": "最省（部分线路提供，默认）",
            "is_default": true,
            "label": "Mini",
            "lane_coverage": {
              "supported": 10,
              "total": 17
            },
            "value": "mini"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "480p",
        "description": "480P / 720P / 1080P / 4K 可选。4K 为满血档独有, 按秒计费最贵。",
        "enum": [
          "480p",
          "720p",
          "1080p",
          "4k"
        ],
        "enum_values_by_quality": {
          "fast": [
            "480p",
            "720p"
          ],
          "mini": [
            "480p",
            "720p"
          ],
          "标准": [
            "1080p",
            "480p",
            "4k",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "最省",
            "is_default": true,
            "label": "480P 经济",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 15,
              "total": 17
            },
            "value": "480p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 16,
              "total": 17
            },
            "value": "720p"
          },
          {
            "label": "1080P 全高清",
            "label_en": "1080p Full HD",
            "lane_coverage": {
              "supported": 10,
              "total": 17
            },
            "value": "1080p"
          },
          {
            "description": "最清晰，仅满血档，按秒计费最贵",
            "label": "4K 极清",
            "label_en": "4K Ultra HD",
            "lane_coverage": {
              "supported": 3,
              "total": 17
            },
            "value": "4k"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "return_last_frame": {
        "affects_l2": false,
        "description": "额外返回成片最后一帧的图片，方便把它当作下一段的首帧接着往下拍（接镜/续写）。不额外收费。部分线路不提供。",
        "label": {
          "en": "Also output last frame",
          "zh": "同时输出末帧图"
        },
        "required": false,
        "type": "bool",
        "ui_widget": "switch"
      },
      "videos": {
        "accept_formats": [
          "mp4",
          "mov"
        ],
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "combined_duration_budget": true,
        "description": "参考视频 (≤3 段, 每段 ≥2s, 合计 ≤15s, 帧率 24-59.94fps 超出自动适配). 用途: 动作复刻/运镜; **只传视频 = 视频延续** (接着这段往下拍); **视频 + 参考图 = 视频编辑** (把片里的商品/角色换成图里的). ⚠ 参考视频不能跟首帧/尾帧同时用 (厂商互斥, 会被拒). prompt 用 @视频1~@视频3 引用.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 16,
          "total": 17
        },
        "max_bytes": 52428800,
        "max_edge_px": 1280,
        "max_fps": 59.94,
        "max_items": 3,
        "max_items_by_mode": {
          "edit": 3,
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_pixels": 2086876,
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "min_edge_px": 300,
        "min_fps": 24,
        "min_pixels": 409600,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "grok-imagine-1-5-7tu-special",
    "publicId": "gk-imagine-1-5-7tu-special",
    "name": "GK Imagine 1.5 Pro",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "description": "选择视频宽高比.",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "3:2",
          "2:3"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合B站/YouTube横屏",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合抖音/短视频竖屏",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合社交方图",
            "label": "方图 1:1",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "传统屏幕比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "4:3"
          },
          {
            "description": "海报/小红书竖图",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "3:4"
          },
          {
            "description": "相机原生比例",
            "label": "横屏 3:2",
            "label_en": "3:2 Landscape",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "3:2"
          },
          {
            "description": "竖版相机比例",
            "label": "竖屏 2:3",
            "label_en": "2:3 Portrait",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "2:3"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "radio"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "3",
        "description": "视频时长请选择可用档位；具体档位随所选渠道和参数变化。",
        "enum": [
          "3",
          "4",
          "5",
          "6",
          "8",
          "10",
          "12",
          "15"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "最快",
            "is_default": true,
            "label": "3秒",
            "label_en": "3s",
            "value": "3"
          },
          {
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "description": "最长",
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "可上传最多 14 张参考图作为画面主体/起点；不传则按提示词纯文生。",
        "label": {
          "en": "Reference images (optional, up to 14)",
          "zh": "参考图（最多 14 张，可不传）"
        },
        "max_bytes": 5242880,
        "max_items": 14,
        "max_items_by_mode": {
          "first-frame": 14,
          "first-last": 2,
          "reference": 14,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "reference",
        "description": "text-to-video=纯文生 / first-frame=单图首帧 / reference=参考图生成 (最多 14 张) / first-last=首尾帧。",
        "enum": [
          "text-to-video",
          "first-frame",
          "reference",
          "first-last"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "只写描述, 无需上传",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "单张图作画面起点",
            "label": "首帧图生",
            "label_en": "First frame to video",
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "最多 14 张参考图",
            "is_default": true,
            "label": "参考图生成",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "首帧 + 尾帧两张图",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "ref_min": 2,
            "value": "first-last"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "480p",
        "description": "可用清晰度档位随所选渠道和参数变化。",
        "enum": [
          "480p",
          "720p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "更快出片",
            "is_default": true,
            "label": "480P 标清",
            "label_en": "480p SD",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "480p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "value": "720p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "voices": {
        "affects_l2": false,
        "description": "预设配音音色，最多选 3 个。只选一个时人物固定用这个声音说话；选多个时模型会按人物的性别、年龄自己分配这些声音，在描述里写 AUDIO_n 指定谁用哪个不起作用。要固定某个人的声音就只选一个。",
        "enum": [
          "eve",
          "ara",
          "luna",
          "ursa",
          "celeste",
          "iris",
          "carina",
          "rex",
          "leo",
          "sal",
          "zagan",
          "helix",
          "orion",
          "altair",
          "zenith",
          "perseus",
          "helios",
          "lux",
          "kepler",
          "rigel",
          "cosmo",
          "sirius",
          "lumen",
          "castor",
          "naksh",
          "atlas"
        ],
        "label": {
          "en": "Voice",
          "zh": "配音音色"
        },
        "max_items": 3,
        "options": [
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Eve",
            "label_en": "Eve",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/eve.mp3",
            "tags": [
              "female"
            ],
            "value": "eve"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Ara",
            "label_en": "Ara",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/ara.mp3",
            "tags": [
              "female"
            ],
            "value": "ara"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Luna",
            "label_en": "Luna",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/luna.mp3",
            "tags": [
              "female"
            ],
            "value": "luna"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Ursa",
            "label_en": "Ursa",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/ursa.mp3",
            "tags": [
              "female"
            ],
            "value": "ursa"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Celeste",
            "label_en": "Celeste",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/celeste.mp3",
            "tags": [
              "female"
            ],
            "value": "celeste"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Iris",
            "label_en": "Iris",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/iris.mp3",
            "tags": [
              "female"
            ],
            "value": "iris"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Carina",
            "label_en": "Carina",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/carina.mp3",
            "tags": [
              "female"
            ],
            "value": "carina"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Rex",
            "label_en": "Rex",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/rex.mp3",
            "tags": [
              "male"
            ],
            "value": "rex"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Leo",
            "label_en": "Leo",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/leo.mp3",
            "tags": [
              "male"
            ],
            "value": "leo"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Sal",
            "label_en": "Sal",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/sal.mp3",
            "tags": [
              "male"
            ],
            "value": "sal"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Zagan",
            "label_en": "Zagan",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/zagan.mp3",
            "tags": [
              "male"
            ],
            "value": "zagan"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Helix",
            "label_en": "Helix",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/helix.mp3",
            "tags": [
              "male"
            ],
            "value": "helix"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Orion",
            "label_en": "Orion",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/orion.mp3",
            "tags": [
              "male"
            ],
            "value": "orion"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Altair",
            "label_en": "Altair",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/altair.mp3",
            "tags": [
              "male"
            ],
            "value": "altair"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Zenith",
            "label_en": "Zenith",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/zenith.mp3",
            "tags": [
              "male"
            ],
            "value": "zenith"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Perseus",
            "label_en": "Perseus",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/perseus.mp3",
            "tags": [
              "male"
            ],
            "value": "perseus"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Helios",
            "label_en": "Helios",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/helios.mp3",
            "tags": [
              "male"
            ],
            "value": "helios"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Lux",
            "label_en": "Lux",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/lux.mp3",
            "tags": [
              "male"
            ],
            "value": "lux"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Kepler",
            "label_en": "Kepler",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/kepler.mp3",
            "tags": [
              "male"
            ],
            "value": "kepler"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Rigel",
            "label_en": "Rigel",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/rigel.mp3",
            "tags": [
              "male"
            ],
            "value": "rigel"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Cosmo",
            "label_en": "Cosmo",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/cosmo.mp3",
            "tags": [
              "male"
            ],
            "value": "cosmo"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Sirius",
            "label_en": "Sirius",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/sirius.mp3",
            "tags": [
              "male"
            ],
            "value": "sirius"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Lumen",
            "label_en": "Lumen",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/lumen.mp3",
            "tags": [
              "male"
            ],
            "value": "lumen"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Castor",
            "label_en": "Castor",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/castor.mp3",
            "tags": [
              "male"
            ],
            "value": "castor"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Naksh",
            "label_en": "Naksh",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/naksh.mp3",
            "tags": [
              "male"
            ],
            "value": "naksh"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Atlas",
            "label_en": "Atlas",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "preview_url": "/audio/voice-previews/grok-imagine/atlas.mp3",
            "tags": [
              "male"
            ],
            "value": "atlas"
          }
        ],
        "required": false,
        "type": "multi_enum",
        "ui_widget": ""
      }
    }
  },
  {
    "model": "minimax-h3",
    "publicId": "minimax-h3",
    "name": "MiniMax H3",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "reference"
          ]
        },
        "default": "16:9",
        "description": "视频画幅比例 (2K 档按比例重排像素: 21:9→2944×1248 / 16:9→2560×1440 / 1:1→1440×1440 / 9:16→1440×2560)。首帧/尾帧模式下由输入图决定, 该选项被忽略。",
        "enum": [
          "16:9",
          "9:16",
          "21:9",
          "4:3",
          "1:1",
          "3:4"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "is_default": true,
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "lane_coverage": {
              "supported": 20,
              "total": 21
            },
            "value": "9:16"
          },
          {
            "label": "21:9 超宽屏",
            "label_en": "21:9 Ultrawide",
            "lane_coverage": {
              "supported": 8,
              "total": 21
            },
            "value": "21:9"
          },
          {
            "label": "4:3 横版",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 6,
              "total": 21
            },
            "value": "4:3"
          },
          {
            "label": "1:1 方形",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 12,
              "total": 21
            },
            "value": "1:1"
          },
          {
            "label": "3:4 竖版",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 6,
              "total": 21
            },
            "value": "3:4"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "audios": {
        "affects_l2": false,
        "description": "参考音频 (≤3 段, 合计 ≤15s, WAV/MP3, 用于音色/配乐参考)。需搭配 ≥1 张参考图或参考视频, 不能单独使用。",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 11,
          "total": 21
        },
        "max_bytes": 15728640,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": false,
        "default": "4",
        "description": "视频时长 (4~15 秒任意整数, 部分线路支持到 30 秒; 默认 5 秒; 按秒计价)。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30"
        ],
        "label": {
          "en": "Duration",
          "zh": "时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 9,
              "total": 21
            },
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "lane_coverage": {
              "supported": 18,
              "total": 21
            },
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 18,
              "total": 21
            },
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 18,
              "total": 21
            },
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 18,
              "total": 21
            },
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 18,
              "total": 21
            },
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "16秒",
            "label_en": "16s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "16"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "17秒",
            "label_en": "17s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "17"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "18秒",
            "label_en": "18s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "18"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "19秒",
            "label_en": "19s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "19"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "20秒",
            "label_en": "20s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "20"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "21秒",
            "label_en": "21s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "21"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "22秒",
            "label_en": "22s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "22"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "23秒",
            "label_en": "23s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "23"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "24秒",
            "label_en": "24s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "24"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "25秒",
            "label_en": "25s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "25"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "26秒",
            "label_en": "26s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "26"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "27秒",
            "label_en": "27s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "27"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "28秒",
            "label_en": "28s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "28"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "29秒",
            "label_en": "29s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "29"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "label": "30秒",
            "label_en": "30s",
            "lane_coverage": {
              "supported": 1,
              "total": 21
            },
            "value": "30"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "上传参考图 / 底稿。传公网可访问的 http(s) URL, 或 data URL (data:image/...;base64,..., 平台会先转存为公网地址再发给厂商); 单图传字符串, 多图传数组。单张体积与尺寸上限见本字段 max_bytes / max_edge_px。",
        "localized_description": {
          "en": "Reference image(s) / base image. Pass a publicly reachable http(s) URL or a data URL (data:image/...;base64,...; the platform stores it and sends the vendor a public URL). Use a string for one image, an array for several. Per-image size limits: see this field's max_bytes / max_edge_px."
        },
        "max_bytes": 31457280,
        "max_edge_px": 5760,
        "max_items": 9,
        "max_items_by_mode": {
          "first-frame": 9,
          "first-last": 9,
          "reference": 9,
          "text-to-video": 0
        },
        "min_edge_px": 256,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯 prompt / first-frame=首帧图起始 / first-last=首尾帧控制起止 / reference=多模态参考生 (参考图+参考视频+参考音频)。首尾帧与参考素材不能混用。",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯 prompt",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 16,
              "total": 21
            },
            "value": "text-to-video"
          },
          {
            "description": "1 图作为视频起始画面",
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "lane_coverage": {
              "supported": 13,
              "total": 21
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "首+尾 2 图控制起止",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 12,
              "total": 21
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "参考图 ≤9 + 参考视频 ≤3 + 参考音频 ≤3",
            "label": "多模态参考",
            "label_en": "Multimodal reference",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "default": "2k",
        "description": "分辨率按已选渠道提供：极速档 480P、省钱档 768P、高清 1080P 或超清 2K。实际像素会随画面比例重排。",
        "enum": [
          "480p",
          "768p",
          "1080p",
          "2k"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "description": "更省更快",
            "label": "480P 标清",
            "label_en": "480p SD",
            "lane_coverage": {
              "supported": 6,
              "total": 21
            },
            "value": "480p"
          },
          {
            "description": "标准清晰度",
            "label": "768P 标准",
            "label_en": "768p Standard",
            "lane_coverage": {
              "supported": 19,
              "total": 21
            },
            "value": "768p"
          },
          {
            "description": "介于标准与超清之间",
            "label": "1080P 高清",
            "label_en": "1080p HD",
            "lane_coverage": {
              "supported": 2,
              "total": 21
            },
            "value": "1080p"
          },
          {
            "description": "最高清晰度",
            "is_default": true,
            "label": "2K 超清",
            "label_en": "2K Ultra HD",
            "lane_coverage": {
              "supported": 4,
              "total": 21
            },
            "value": "2k"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "参考视频 (≤3 段, 单段 2~15s, 合计 ≤15s, 长边 ≤1536px, MP4/MOV)。仅多模态参考模式可用, 不能与首/尾帧混用。注意: 参考视频的时长会计入按秒计费 (预估价已包含)。",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 8,
          "total": 21
        },
        "max_bytes": 52428800,
        "max_edge_px": 1536,
        "max_fps": 60,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 2,
        "min_edge_px": 256,
        "min_fps": 23.976,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "muse-video",
    "publicId": "mu-video",
    "name": "MU Video",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference",
            "director"
          ]
        },
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "3:2",
          "2:3"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合电脑、电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "1:1"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "4:3"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "3:4"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "description": "仅 10 秒文生 / 参考生",
            "label": "横屏 3:2",
            "label_en": "3:2 Landscape",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "3:2"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "description": "仅 10 秒文生 / 参考生",
            "label": "竖屏 2:3",
            "label_en": "2:3 Portrait",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "2:3"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference",
            "director"
          ]
        },
        "default": "10",
        "description": "视频时长 1–10 秒任选, 或 20 / 30 / 40 / 50 / 60 秒 (导演模式可选 10 / 20 / 30 / 60 秒). 成片实际时长可能与所选时长有误差 (偶尔偏短或偏长). 导演模式以外, 实际价格以下单时的估价为准。",
        "enum": [
          "1",
          "2",
          "3",
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "20",
          "30",
          "40",
          "50",
          "60"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "label": "1秒",
            "label_en": "1s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "1"
          },
          {
            "label": "2秒",
            "label_en": "2s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "2"
          },
          {
            "label": "3秒",
            "label_en": "3s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "3"
          },
          {
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "4"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "label": "5秒",
            "label_en": "5s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "9"
          },
          {
            "is_default": true,
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "director"
              ]
            },
            "label": "20秒",
            "label_en": "20s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "20"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "director"
              ]
            },
            "label": "30秒",
            "label_en": "30s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "30"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference"
              ]
            },
            "label": "40秒",
            "label_en": "40s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "40"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference"
              ]
            },
            "label": "50秒",
            "label_en": "50s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "50"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "director"
              ]
            },
            "label": "60秒",
            "label_en": "60s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "60"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "图生视频: 1 张作首帧; 首尾帧: 2 张 (开头 / 结尾); 参考生: 参考图片 (人物形象 / 物品 / 场景等), 最多 9 张 (超过 4 张时仅 10 秒); 视频续写: 可选 1 张, 让其中的人物或物品出现在续写段. 不传则纯文生.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_items": 9,
        "max_items_by_mode": {
          "director": 6,
          "extend": 1,
          "first-frame": 1,
          "first-last": 2,
          "reference": 9,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "reference",
        "description": "text-to-video=纯文生 / first-frame=单图作首帧图生 / first-last=首尾帧 (2 图控制起止) / reference=参考生 (参考图片融合) / director=导演模式 (按剧情自动分镜成片, 可带 ≤6 张角色或场景参考图, 按实际成片秒数计费) / extend=视频续写.",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference",
          "director",
          "extend"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文字直接生成",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "单图作首帧",
            "label": "图生视频",
            "label_en": "Image to video",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "首+尾 2 张控制起止",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "参考图片融合",
            "is_default": true,
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "按剧情自动分镜成片, 按实际成片秒数结算 (先按上限预扣, 多退)",
            "label": "导演模式",
            "label_en": "Director mode (story-driven shots, billed by actual seconds)",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "director"
          },
          {
            "description": "上传一段 ≤10 秒视频, 原片保留并接着往后续写, 成片 20 秒",
            "label": "视频续写",
            "label_en": "Video extend (keeps the clip, adds 10s)",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "mute_voice": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": false,
        "description": "开启后画面中的人物仍按台词和情绪做口型，但音轨里人物不出声，环境音、动作音效和背景音乐保留，方便后期单独配音。默认关闭（人物正常发声）。",
        "label": {
          "en": "Mute character voices",
          "zh": "人物静音"
        },
        "required": false,
        "type": "bool",
        "ui_widget": "switch"
      },
      "resolution": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference",
            "director"
          ]
        },
        "default": "720p",
        "enum": [
          "720p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "is_default": true,
            "label": "720P 标准",
            "label_en": "720p Standard",
            "value": "720p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "skill_preset": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "description": "给视频附加电影学运镜 / 转场手法，可多选叠加。不选：10 秒以内不加技能，20 秒以上自动用前景遮挡转场；选「关闭」：完全按你的提示词执行（不能与其它技能同选）。",
        "enum": [
          "none",
          "occlusion_wipe",
          "cut_on_action",
          "match_cut",
          "whip_pan",
          "dolly_zoom_oner",
          "over_shoulder_axis",
          "rack_focus_mood",
          "action_choreography",
          "manju_director",
          "dutch_angle_thriller",
          "micro_drama_hook",
          "emotion_micro_acting",
          "xianxia_speed_ramp",
          "tvc_product_hero",
          "auteur_wong_kar_wai",
          "spatial_blocking_continuity"
        ],
        "exclusive_options": [
          "none"
        ],
        "label": {
          "en": "Cinematography skills",
          "zh": "运镜转场技能"
        },
        "max_items": 16,
        "options": [
          {
            "description": "不注入任何内置技能",
            "label": "关闭",
            "label_en": "Off",
            "value": "none"
          },
          {
            "description": "用场景内前景物遮住镜头完成无缝转场",
            "label": "前景遮挡转场",
            "label_en": "Occlusion wipe",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "occlusion_wipe"
          },
          {
            "description": "动作发力点切换机位和景别",
            "label": "动接动切镜",
            "label_en": "Cut on action",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "cut_on_action"
          },
          {
            "description": "图形 / 动作相似性衔接",
            "label": "匹配转场",
            "label_en": "Match cut",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "match_cut"
          },
          {
            "description": "高速甩镜隐藏剪辑点",
            "label": "甩镜转场",
            "label_en": "Whip pan",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "whip_pan"
          },
          {
            "description": "希区柯克变焦与推轨",
            "label": "变焦推轨一镜到底",
            "label_en": "Dolly zoom / one-take",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "dolly_zoom_oner"
          },
          {
            "description": "180 度轴线与越肩调度",
            "label": "越肩正反打",
            "label_en": "Over-the-shoulder",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "over_shoulder_axis"
          },
          {
            "description": "浅景深焦点转移与情绪空镜",
            "label": "虚实焦点转移",
            "label_en": "Rack focus",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "rack_focus_mood"
          },
          {
            "description": "高燃动作博弈",
            "label": "动作攻防节拍",
            "label_en": "Action choreography",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "action_choreography"
          },
          {
            "description": "漫剧全流程导演技能",
            "label": "漫剧导演",
            "label_en": "Manju director",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "manju_director"
          },
          {
            "description": "倾斜构图营造悬疑压迫",
            "label": "荷兰角悬疑",
            "label_en": "Dutch angle thriller",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "dutch_angle_thriller"
          },
          {
            "description": "短剧开场钩子与付费卡点",
            "label": "短剧钩子",
            "label_en": "Micro-drama hook",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "micro_drama_hook"
          },
          {
            "description": "潜台词微表情与呼吸落点",
            "label": "微表情表演",
            "label_en": "Emotion micro-acting",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "emotion_micro_acting"
          },
          {
            "description": "仙侠变速运镜与法术因果",
            "label": "仙侠变速运镜",
            "label_en": "Xianxia speed ramp",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "xianxia_speed_ramp"
          },
          {
            "description": "商业 TVC 产品受力与微距质感",
            "label": "商业产品特写",
            "label_en": "TVC product hero",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "tvc_product_hero"
          },
          {
            "description": "抽帧霓虹与前景框景",
            "label": "王家卫风格",
            "label_en": "Wong Kar-wai style",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "auteur_wong_kar_wai"
          },
          {
            "description": "三维空间走位与道具连戏",
            "label": "空间走位连戏",
            "label_en": "Spatial blocking",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "spatial_blocking_continuity"
          }
        ],
        "required": false,
        "type": "multi_enum",
        "ui_widget": ""
      },
      "style_preset": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "none",
        "description": "给视频附加一套内置画风提示词。选「不指定」则完全由你的提示词和参考图决定风格。",
        "enum": [
          "none",
          "cinematic_realistic",
          "2d_anime",
          "3d_xianxia",
          "american_comic",
          "cyberpunk_neon",
          "cyberpunk_noir",
          "dark_ink_wuxia",
          "ecommerce_ugc"
        ],
        "label": {
          "en": "Style preset",
          "zh": "画风预设"
        },
        "options": [
          {
            "description": "不附加内置画风",
            "is_default": true,
            "label": "不指定",
            "label_en": "None",
            "value": "none"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "好莱坞真人实拍质感",
            "label": "真人电影感",
            "label_en": "Cinematic live-action",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "cinematic_realistic"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "日漫 / 国漫赛璐璐",
            "label": "2D 动漫",
            "label_en": "2D anime",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "2d_anime"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "高清 3D 国漫修仙 / 玄幻",
            "label": "3D 国漫仙侠",
            "label_en": "3D xianxia",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "3d_xianxia"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "欧美暗黑漫画质感",
            "label": "美漫",
            "label_en": "American comic",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "american_comic"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "霓虹科幻",
            "label": "赛博朋克",
            "label_en": "Cyberpunk neon",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "cyberpunk_neon"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "赛博朋克暗黑系",
            "label": "赛博暗黑",
            "label_en": "Cyberpunk noir",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "cyberpunk_noir"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "东方水墨武侠电影",
            "label": "水墨武侠",
            "label_en": "Ink wuxia",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "dark_ink_wuxia"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference",
                "extend"
              ]
            },
            "description": "商品展示 / 真人种草实拍",
            "label": "电商种草",
            "label_en": "E-commerce UGC",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "ecommerce_ugc"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "视频续写用的源视频 (1 段, ≤10 秒)。成片 = 原视频 + 续写部分, 共 20 秒, 画幅与分辨率跟随原视频。",
        "duration_tolerance_sec": 0,
        "label": {
          "en": "Source video",
          "zh": "源视频"
        },
        "lane_coverage": {
          "supported": 1,
          "total": 3
        },
        "max_items": 1,
        "max_items_by_mode": {
          "director": 0,
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "reference": 0,
          "text-to-video": 0
        },
        "max_total_duration_sec": 10,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "wan-3-0",
    "publicId": "wan-3-0",
    "name": "Wan 3.0",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "3:4",
          "4:3",
          "1:1"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "适合电脑、电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "3:4"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "4:3"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "1:1"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "accept_formats": [
          "mp3",
          "wav"
        ],
        "affects_l2": false,
        "description": "参考音频 (≤5 个, 合计总时长 ≤15 秒; 不能单独用, 需配 ≥1 图或视频). 成片会直接用音频原声作人物台词, 音频比视频长时只用开头一段; 不会只借音色或口音去念新台词; 同时带参考视频时可能只部分采用. 想让人物原样说出音频内容, prompt 写「人物说话的声音和内容完全使用@音频1」. prompt 用 @音频1~@音频5 引用.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "max_bytes": 15728640,
        "max_items": 5,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 5,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "min_duration_sec": 1,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "4",
        "description": "视频时长最长 30 秒（原生），越长消耗越多。不同渠道计价方式不同（按秒 / 分档），实际价格以下单时的估价为准。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "19"
          },
          {
            "label": "20秒",
            "label_en": "20s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "20"
          },
          {
            "label": "21秒",
            "label_en": "21s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "21"
          },
          {
            "label": "22秒",
            "label_en": "22s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "22"
          },
          {
            "label": "23秒",
            "label_en": "23s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "23"
          },
          {
            "label": "24秒",
            "label_en": "24s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "24"
          },
          {
            "label": "25秒",
            "label_en": "25s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "25"
          },
          {
            "label": "26秒",
            "label_en": "26s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "26"
          },
          {
            "label": "27秒",
            "label_en": "27s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "27"
          },
          {
            "label": "28秒",
            "label_en": "28s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "28"
          },
          {
            "label": "29秒",
            "label_en": "29s",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "29"
          },
          {
            "label": "30秒",
            "label_en": "30s",
            "value": "30"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 8,
        "aspect_min": 0.125,
        "description": "参考图片 (≤10 张, 人物形象/场景/画风/构图). prompt 用 @图片1~@图片10 引用.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_bytes": 20971520,
        "max_edge_px": 8000,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 10,
          "first-last": 10,
          "reference": 10,
          "text-to-video": 0
        },
        "min_edge_px": 240,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "text-to-video",
        "description": "text-to-video=纯文生 / first-frame=单图作首帧图生 / first-last=首帧+尾帧两张图生成过渡 / reference=参考生 (图/视频/音频多模态素材融合).",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文字直接生成",
            "is_default": true,
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "单图作首帧",
            "label": "图生视频",
            "label_en": "Image to video",
            "lane_coverage": {
              "supported": 6,
              "total": 9
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "上传首帧 + 尾帧，AI 补中间过渡",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 6,
              "total": 9
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "图/视频/音频多模态素材融合",
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "480p",
        "description": "视频清晰度（清晰度越高消耗越多）。480P 最省。",
        "enum": [
          "480p",
          "720p",
          "1080p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "最省，短片够用",
            "is_default": true,
            "label": "480P 省费",
            "label_en": "480p Economy",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "480p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "720p"
          },
          {
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "参考视频 (≤5 段, 合计总时长 ≤15 秒, 用于动作复刻/运镜). prompt 用 @视频1~@视频5 引用. ⚠ 部分渠道会把参考视频时长计入计费时长, 实际价格以下单时的估价为准.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 8,
          "total": 9
        },
        "max_bytes": 104857600,
        "max_edge_px": 4096,
        "max_items": 5,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 5,
          "text-to-video": 0
        },
        "max_ref_plus_output_sec": 30,
        "max_total_duration_sec": 15,
        "min_duration_sec": 1,
        "min_fps": 16,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "wan-3-0-special",
    "publicId": "wan-3-0-special",
    "name": "Wan 3.0 · 特价按次",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "3:4",
          "4:3",
          "1:1"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "视频比例"
        },
        "options": [
          {
            "description": "适合电脑、电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "available": false,
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "unavailable_reason": "支持该选项的渠道暂不可用",
            "value": "3:4"
          },
          {
            "available": false,
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "unavailable_reason": "支持该选项的渠道暂不可用",
            "value": "4:3"
          },
          {
            "available": false,
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "unavailable_reason": "支持该选项的渠道暂不可用",
            "value": "1:1"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "30",
        "description": "一口价 ¥ 固定，**时长不影响价格**。选短档只在需要放参考视频时才有意义（参考视频时长 + 输出时长 ≤ 30 秒）。",
        "enum": [
          "30",
          "25",
          "20",
          "15",
          "10",
          "5"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "满档 30 秒, 单价与短档相同",
            "is_default": true,
            "label": "30秒（一口价 · 推荐）",
            "label_en": "30s (flat price · recommended)",
            "value": "30"
          },
          {
            "description": "留 5 秒给参考视频",
            "label": "25秒（同价）",
            "label_en": "25s (same price)",
            "value": "25"
          },
          {
            "description": "留 10 秒给参考视频",
            "label": "20秒（同价）",
            "label_en": "20s (same price)",
            "value": "20"
          },
          {
            "description": "留 15 秒给参考视频",
            "label": "15秒（同价）",
            "label_en": "15s (same price)",
            "value": "15"
          },
          {
            "description": "留 20 秒给参考视频",
            "label": "10秒（同价）",
            "label_en": "10s (same price)",
            "value": "10"
          },
          {
            "description": "留 25 秒给参考视频; 厂商下限",
            "label": "5秒（同价）",
            "label_en": "5s (same price)",
            "value": "5"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "参考图片 (≤9 张, 短边 ≥240 像素)，可不传 (纯文字生成)。",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_items": 9,
        "max_items_by_mode": {
          "first-frame": 9,
          "reference": 9,
          "text-to-video": 0
        },
        "min_edge_px": 240,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "reference",
        "description": "text-to-video=纯文生 / first-frame=首帧图生视频（视频从这张图开始，锁人物）/ reference=参考生（图 / 视频素材融合）。",
        "enum": [
          "reference",
          "first-frame",
          "text-to-video"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "图 / 视频素材融合",
            "is_default": true,
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "视频从这张图开始, 锁住人物 / 构图",
            "label": "首帧生视频",
            "label_en": "First frame to video",
            "lane_coverage": {
              "supported": 1,
              "total": 2
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "纯文字直接生成",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 1,
              "total": 2
            },
            "value": "text-to-video"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "1080p",
        "description": "720P 高清 / 1080P 全高清。",
        "enum": [
          "720p",
          "1080p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "5-30 秒任选, 可携参考视频",
            "label": "720P 高清",
            "label_en": "720p HD",
            "value": "720p"
          },
          {
            "description": "5-30 秒任选, 可携参考视频",
            "is_default": true,
            "label": "1080P 全高清",
            "label_en": "1080p Full HD",
            "lane_coverage": {
              "supported": 1,
              "total": 2
            },
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "参考视频 (≤5 段, 合计 ≤15 秒)，用于动作复刻 / 运镜。**参考视频时长 + 输出时长 ≤ 30 秒** —— 放参考视频时请把上面的「视频时长」调短（短档与 30 秒同价）。",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "lane_coverage": {
          "supported": 1,
          "total": 2
        },
        "max_edge_px": 4096,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_ref_plus_output_sec": 30,
        "max_total_duration_sec": 15,
        "min_duration_sec": 1,
        "min_fps": 16,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "kling-v4",
    "publicId": "kling-v4",
    "name": "可灵 4.0",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "21:9",
          "adaptive"
        ],
        "enum_values_by_quality": {
          "flash": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16",
            "adaptive"
          ],
          "standard": [
            "16:9",
            "1:1",
            "21:9",
            "3:4",
            "4:3",
            "9:16"
          ]
        },
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合电脑、电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "value": "4:3"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "value": "3:4"
          },
          {
            "description": "电影宽画幅",
            "label": "宽银幕 21:9",
            "label_en": "21:9 Cinematic widescreen",
            "value": "21:9"
          },
          {
            "available_when": {
              "mode": [
                "reference"
              ]
            },
            "description": "参考生按参考素材定画幅 (仅部分线路)",
            "label": "自动",
            "label_en": "Auto",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "value": "adaptive"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "affects_l2": false,
        "description": "参考音频 (说话人音色参考, 建议 5-15 秒干净人声 mp3). 台词写在提示词的引号里, 人物会用参考音频的音色说出来; 画面人物与参考声音性别不一致时可能不生效. prompt 用 @音频1 引用. 仅部分线路支持.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "lane_coverage": {
          "supported": 3,
          "total": 5
        },
        "max_combined_items": 15,
        "max_items": 3,
        "max_items_by_mode": {
          "edit": 0,
          "extend": 0,
          "first-frame": 0,
          "first-last": 0,
          "keyframes": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_items_by_quality": {
          "flash": 0,
          "standard": 3
        },
        "min_duration_sec": 5,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference",
            "keyframes",
            "extend"
          ]
        },
        "default": "5",
        "description": "视频时长 3-30 秒，按秒计费，越长消耗越多。实际价格以下单时的估价为准。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30",
          "3"
        ],
        "enum_values_by_quality": {
          "flash": [
            "10",
            "11",
            "12",
            "13",
            "14",
            "15",
            "16",
            "17",
            "18",
            "19",
            "20",
            "3",
            "4",
            "5",
            "6",
            "7",
            "8",
            "9"
          ],
          "standard": [
            "10",
            "11",
            "12",
            "13",
            "14",
            "15",
            "16",
            "17",
            "18",
            "19",
            "20",
            "21",
            "22",
            "23",
            "24",
            "25",
            "26",
            "27",
            "28",
            "29",
            "3",
            "30",
            "4",
            "5",
            "6",
            "7",
            "8",
            "9"
          ]
        },
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "4"
          },
          {
            "is_default": true,
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "value": "19"
          },
          {
            "label": "20秒",
            "label_en": "20s",
            "value": "20"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "21秒",
            "label_en": "21s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "21"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "22秒",
            "label_en": "22s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "22"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "23秒",
            "label_en": "23s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "23"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "24秒",
            "label_en": "24s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "24"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "25秒",
            "label_en": "25s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "25"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "26秒",
            "label_en": "26s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "26"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "27秒",
            "label_en": "27s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "27"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "28秒",
            "label_en": "28s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "28"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "29秒",
            "label_en": "29s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "29"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "label": "30秒",
            "label_en": "30s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "30"
          },
          {
            "label": "3秒",
            "label_en": "3s",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "3"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "dynamic_range": {
        "affects_l2": true,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "sdr",
        "description": "SDR=标准动态范围 (默认) / HDR=10bit HDR (仅 1080P / 4K, 部分线路支持, 按成片秒数另加费用; 在线预览为兼容版, 下载可选 HDR 原片, 需在支持 HDR 的设备上观看).",
        "enum": [
          "sdr",
          "hdr"
        ],
        "label": {
          "en": "Dynamic range",
          "zh": "动态范围"
        },
        "options": [
          {
            "is_default": true,
            "label": "SDR 标准",
            "label_en": "SDR",
            "value": "sdr"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ],
              "resolution": [
                "1080p",
                "4k"
              ]
            },
            "description": "10bit HDR, 仅 1080P / 4K; 下载可选 HDR 原片",
            "label": "HDR 高动态范围",
            "label_en": "HDR",
            "lane_coverage": {
              "supported": 1,
              "total": 5
            },
            "value": "hdr"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "aspect_max": 2.5,
        "aspect_min": 0.4,
        "description": "参考图片 (人物形象 / 场景 / 画风等). prompt 用 @图片1 起引用. 不传则纯文生.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_combined_items": 15,
        "max_items": 10,
        "max_items_by_mode": {
          "edit": 10,
          "extend": 0,
          "first-frame": 10,
          "first-last": 2,
          "keyframes": 10,
          "reference": 10,
          "text-to-video": 0
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "keep_original_audio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "reference"
          ]
        },
        "description": "参考生带参考视频时, 成片保留第一段参考视频的原声 (不重新生成声音; 第一段参考视频没有声音时成片也没有). 仅部分线路支持.",
        "label": {
          "en": "Keep original audio",
          "zh": "保留原声"
        },
        "required": false,
        "requires_media": [
          "videos"
        ],
        "type": "bool",
        "ui_widget": "switch"
      },
      "mode": {
        "affects_l2": false,
        "default": "reference",
        "description": "text-to-video=纯文生 / first-frame=首帧图生视频 (第 1 张图是首帧; 部分线路可再附参考图, 第 2 张起按参考图用, 图片合计 ≤10) / first-last=首尾帧 (首帧 + 尾帧, 仅标准版部分线路) / keyframes=多关键帧 (按顺序上传 2-10 张图: 第 1 张首帧、最后 1 张尾帧、中间的按先后是中间帧; 仅标准版部分线路) / reference=参考生 (参考图片、参考视频、参考音频等素材融合) / edit=视频编辑 (上传 1 段视频 + 用文字说要改什么, 时长跟随原视频; 可另传参考图作替换对象或目标风格; 仅部分线路) / extend=视频续写 (上传 1 段视频接着往后生成, 时长选的是新增部分, 成片 = 原视频 + 新增; 仅 Flash 快速版).",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "keyframes",
          "reference",
          "edit",
          "extend"
        ],
        "enum_values_by_quality": {
          "flash": [
            "edit",
            "extend",
            "first-frame",
            "reference",
            "text-to-video"
          ],
          "standard": [
            "edit",
            "first-frame",
            "first-last",
            "keyframes",
            "reference",
            "text-to-video"
          ]
        },
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文字直接生成",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "第 1 张图是首帧, 视频从这张图开始; 部分线路可再附参考图 (第 2 张起, 如人物设定图)",
            "label": "首帧",
            "label_en": "First frame",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "上传首帧 + 尾帧, 生成两者之间的过渡 (仅标准版)",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "按顺序上传 2-10 张图: 第 1 张首帧、最后 1 张尾帧、中间的按先后是中间帧 (仅标准版)",
            "label": "多关键帧",
            "label_en": "Keyframes",
            "lane_coverage": {
              "supported": 1,
              "total": 5
            },
            "ref_min": 2,
            "value": "keyframes"
          },
          {
            "description": "参考图片 / 视频素材融合",
            "is_default": true,
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          },
          {
            "description": "上传 1 段视频 + 用文字说要改什么 (增删换元素、改风格), 时长跟随原视频",
            "label": "视频编辑",
            "label_en": "Video edit",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "ref_min_videos": 1,
            "value": "edit"
          },
          {
            "description": "上传 1 段视频接着往后生成; 时长选的是新增部分, 成片 = 原视频 + 新增 (仅 Flash 快速版)",
            "label": "视频续写",
            "label_en": "Video extend",
            "lane_coverage": {
              "supported": 1,
              "total": 5
            },
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "standard",
        "description": "standard=标准版 (可灵 4.0 主模型: 原生 720P, 部分线路 1080P / 4K, 3-30 秒, 参考音频) / flash=Flash 快速版 (可灵 4.0 Flash: 仅 720P, 3-20 秒, 不收参考音频与尾帧; 按秒计价与标准版不同, 以下单时的估价为准).",
        "enum": [
          "standard",
          "flash"
        ],
        "enum_values_by_quality": {
          "flash": [
            "flash"
          ],
          "standard": [
            "standard"
          ]
        },
        "label": {
          "en": "Version tier",
          "zh": "版本档位"
        },
        "options": [
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "description": "可灵 4.0 主模型",
            "is_default": true,
            "label": "标准版",
            "label_en": "Standard",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "standard"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference",
                "edit",
                "extend"
              ]
            },
            "description": "可灵 4.0 Flash: 仅 720P, 3-20 秒",
            "label": "Flash 快速版",
            "label_en": "Flash",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "value": "flash"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "720p",
        "description": "视频清晰度 (原生 720P; 1080P / 4K 仅部分线路支持, 消耗更多).",
        "enum": [
          "720p",
          "1080p",
          "4k"
        ],
        "enum_values_by_quality": {
          "flash": [
            "720p"
          ],
          "standard": [
            "1080p",
            "4k",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "is_default": true,
            "label": "720P 高清",
            "label_en": "720p HD",
            "value": "720p"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "keyframes",
                "reference",
                "edit"
              ]
            },
            "description": "仅部分线路支持",
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "1080p"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "reference"
              ]
            },
            "description": "仅文生与参考生, 部分线路支持, 消耗更多",
            "label": "4K 超高清",
            "label_en": "4K Ultra HD",
            "lane_coverage": {
              "supported": 1,
              "total": 5
            },
            "value": "4k"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "参考视频 (动作 / 运镜参考); 视频编辑时第 1 段是要编辑的原视频 (不截短). 仅部分线路支持.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "max_bytes": 64000000,
        "max_combined_items": 15,
        "max_edge_px": 4553,
        "max_fps": 60,
        "max_items": 5,
        "max_items_by_mode": {
          "edit": 5,
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "keyframes": 0,
          "reference": 5,
          "text-to-video": 0
        },
        "max_pixels": 8294400,
        "min_duration_sec_by_mode": {
          "edit": 3,
          "first-frame": 3,
          "first-last": 3,
          "reference": 3
        },
        "min_edge_px": 700,
        "min_fps": 24,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "grok-imagine-1.5",
    "publicId": "gk-imagine-1.5",
    "name": "GK Imagine 1.5",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "description": "选择视频宽高比.",
        "enum": [
          "16:9",
          "9:16",
          "1:1"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合B站/YouTube横屏",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合抖音/短视频竖屏",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "9:16"
          },
          {
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "lane_coverage": {
              "supported": 4,
              "total": 9
            },
            "value": "1:1"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "radio"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": false,
        "default": "4",
        "description": "视频时长（秒）。",
        "enum": [
          "6",
          "10",
          "15",
          "20",
          "30",
          "4",
          "8",
          "12"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "description": "生成6秒视频",
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "description": "生成10秒视频",
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "description": "生成15秒视频",
            "label": "15秒",
            "label_en": "15s",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "15"
          },
          {
            "available_when": {
              "resolution": [
                "480p",
                "720p"
              ]
            },
            "description": "生成20秒视频",
            "label": "20秒",
            "label_en": "20s",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "value": "20"
          },
          {
            "available_when": {
              "resolution": [
                "480p",
                "720p"
              ]
            },
            "description": "生成30秒视频",
            "label": "30秒",
            "label_en": "30s",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "value": "30"
          },
          {
            "is_default": true,
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 4,
              "total": 9
            },
            "value": "4"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 6,
              "total": 9
            },
            "value": "8"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 6,
              "total": 9
            },
            "value": "12"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "images": {
        "affects_l2": false,
        "description": "可上传参考图；可用张数和生成模式随所选渠道和参数变化。",
        "label": {
          "en": "Reference images",
          "zh": "参考图"
        },
        "max_bytes": 5242880,
        "max_items": 14,
        "max_items_by_mode": {
          "first-frame": 14,
          "first-last": 2,
          "reference": 14,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 / first-frame=单图首帧 / reference=参考图生成 / first-last=首尾帧。",
        "enum": [
          "text-to-video",
          "first-frame",
          "reference",
          "first-last"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "只写描述, 无需上传",
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "text-to-video"
          },
          {
            "description": "单张图作画面起点",
            "is_default": true,
            "label": "首帧图生",
            "label_en": "First frame to video",
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "多张参考图",
            "label": "参考图生成",
            "label_en": "Reference to video",
            "lane_coverage": {
              "supported": 7,
              "total": 9
            },
            "value": "reference"
          },
          {
            "description": "首帧 + 尾帧两张图",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 2,
              "total": 9
            },
            "ref_min": 2,
            "value": "first-last"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "default": "480p",
        "description": "视频清晰度.",
        "enum": [
          "720p",
          "480p",
          "1080p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "lane_coverage": {
              "supported": 8,
              "total": 9
            },
            "value": "720p"
          },
          {
            "description": "更省更快",
            "is_default": true,
            "label": "480P 标清",
            "label_en": "480p SD",
            "lane_coverage": {
              "supported": 6,
              "total": 9
            },
            "value": "480p"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame"
              ]
            },
            "label": "1080P 全高清",
            "label_en": "1080p Full HD",
            "lane_coverage": {
              "supported": 2,
              "total": 9
            },
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "voices": {
        "affects_l2": false,
        "description": "预设配音音色，最多选 3 个。只选一个时人物固定用这个声音说话；选多个时模型会按人物的性别、年龄自己分配这些声音，在描述里写 AUDIO_n 指定谁用哪个不起作用。要固定某个人的声音就只选一个。",
        "enum": [
          "eve",
          "ara",
          "luna",
          "ursa",
          "celeste",
          "iris",
          "carina",
          "rex",
          "leo",
          "sal",
          "zagan",
          "helix",
          "orion",
          "altair",
          "zenith",
          "perseus",
          "helios",
          "lux",
          "kepler",
          "rigel",
          "cosmo",
          "sirius",
          "lumen",
          "castor",
          "naksh",
          "atlas"
        ],
        "label": {
          "en": "Voice",
          "zh": "配音音色"
        },
        "max_items": 3,
        "options": [
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Eve",
            "label_en": "Eve",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/eve.mp3",
            "tags": [
              "female"
            ],
            "value": "eve"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Ara",
            "label_en": "Ara",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/ara.mp3",
            "tags": [
              "female"
            ],
            "value": "ara"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Luna",
            "label_en": "Luna",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/luna.mp3",
            "tags": [
              "female"
            ],
            "value": "luna"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Ursa",
            "label_en": "Ursa",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/ursa.mp3",
            "tags": [
              "female"
            ],
            "value": "ursa"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Celeste",
            "label_en": "Celeste",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/celeste.mp3",
            "tags": [
              "female"
            ],
            "value": "celeste"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Iris",
            "label_en": "Iris",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/iris.mp3",
            "tags": [
              "female"
            ],
            "value": "iris"
          },
          {
            "description": "女声",
            "description_en": "Female voice",
            "label": "Carina",
            "label_en": "Carina",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/carina.mp3",
            "tags": [
              "female"
            ],
            "value": "carina"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Rex",
            "label_en": "Rex",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/rex.mp3",
            "tags": [
              "male"
            ],
            "value": "rex"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Leo",
            "label_en": "Leo",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/leo.mp3",
            "tags": [
              "male"
            ],
            "value": "leo"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Sal",
            "label_en": "Sal",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/sal.mp3",
            "tags": [
              "male"
            ],
            "value": "sal"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Zagan",
            "label_en": "Zagan",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/zagan.mp3",
            "tags": [
              "male"
            ],
            "value": "zagan"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Helix",
            "label_en": "Helix",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/helix.mp3",
            "tags": [
              "male"
            ],
            "value": "helix"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Orion",
            "label_en": "Orion",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/orion.mp3",
            "tags": [
              "male"
            ],
            "value": "orion"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Altair",
            "label_en": "Altair",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/altair.mp3",
            "tags": [
              "male"
            ],
            "value": "altair"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Zenith",
            "label_en": "Zenith",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/zenith.mp3",
            "tags": [
              "male"
            ],
            "value": "zenith"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Perseus",
            "label_en": "Perseus",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/perseus.mp3",
            "tags": [
              "male"
            ],
            "value": "perseus"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Helios",
            "label_en": "Helios",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/helios.mp3",
            "tags": [
              "male"
            ],
            "value": "helios"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Lux",
            "label_en": "Lux",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/lux.mp3",
            "tags": [
              "male"
            ],
            "value": "lux"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Kepler",
            "label_en": "Kepler",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/kepler.mp3",
            "tags": [
              "male"
            ],
            "value": "kepler"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Rigel",
            "label_en": "Rigel",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/rigel.mp3",
            "tags": [
              "male"
            ],
            "value": "rigel"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Cosmo",
            "label_en": "Cosmo",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/cosmo.mp3",
            "tags": [
              "male"
            ],
            "value": "cosmo"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Sirius",
            "label_en": "Sirius",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/sirius.mp3",
            "tags": [
              "male"
            ],
            "value": "sirius"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Lumen",
            "label_en": "Lumen",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/lumen.mp3",
            "tags": [
              "male"
            ],
            "value": "lumen"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Castor",
            "label_en": "Castor",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/castor.mp3",
            "tags": [
              "male"
            ],
            "value": "castor"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Naksh",
            "label_en": "Naksh",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/naksh.mp3",
            "tags": [
              "male"
            ],
            "value": "naksh"
          },
          {
            "description": "男声",
            "description_en": "Male voice",
            "label": "Atlas",
            "label_en": "Atlas",
            "lane_coverage": {
              "supported": 1,
              "total": 9
            },
            "preview_url": "/audio/voice-previews/grok-imagine/atlas.mp3",
            "tags": [
              "male"
            ],
            "value": "atlas"
          }
        ],
        "required": false,
        "type": "multi_enum",
        "ui_widget": ""
      }
    }
  },
  {
    "model": "magi-2",
    "publicId": "magi-2",
    "name": "MAGI-2",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "21:9"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合电脑、电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          },
          {
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "description": "电影宽画幅",
            "label": "宽银幕 21:9",
            "label_en": "21:9 Cinematic widescreen",
            "value": "21:9"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "affects_l2": false,
        "description": "参考音频 (声音 / 音色参考). prompt 用 @音频1 起引用.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "max_combined_items": 13,
        "max_items": 5,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 5,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "5",
        "description": "视频时长 4-30 秒，按秒计费，越长消耗越多。实际价格以下单时的估价为准。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "label": "4秒",
            "label_en": "4s",
            "value": "4"
          },
          {
            "is_default": true,
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "value": "19"
          },
          {
            "label": "20秒",
            "label_en": "20s",
            "value": "20"
          },
          {
            "label": "21秒",
            "label_en": "21s",
            "value": "21"
          },
          {
            "label": "22秒",
            "label_en": "22s",
            "value": "22"
          },
          {
            "label": "23秒",
            "label_en": "23s",
            "value": "23"
          },
          {
            "label": "24秒",
            "label_en": "24s",
            "value": "24"
          },
          {
            "label": "25秒",
            "label_en": "25s",
            "value": "25"
          },
          {
            "label": "26秒",
            "label_en": "26s",
            "value": "26"
          },
          {
            "label": "27秒",
            "label_en": "27s",
            "value": "27"
          },
          {
            "label": "28秒",
            "label_en": "28s",
            "value": "28"
          },
          {
            "label": "29秒",
            "label_en": "29s",
            "value": "29"
          },
          {
            "label": "30秒",
            "label_en": "30s",
            "value": "30"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "首帧 / 参考图片. prompt 用 @图片1 起引用. 不传则纯文生.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_combined_items": 13,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 1,
          "first-last": 2,
          "reference": 10,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 / first-frame=首帧图生视频 (1 张图作首帧) / first-last=首尾帧 (第 1 张首帧、第 2 张尾帧) / reference=参考生 (参考图片、参考视频、参考音频融合)。",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文字直接生成",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "第 1 张图是首帧, 视频从这张图开始",
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "第 1 张图是首帧, 第 2 张图是尾帧",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "参考图片 / 视频 / 音频素材融合",
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "1080p",
        "description": "视频清晰度 (当前线路为 1080P 单档).",
        "enum": [
          "1080p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "is_default": true,
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "参考视频 (画面风格 / 动作 / 运镜参考). prompt 用 @视频1 起引用.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "max_combined_items": 13,
        "max_items": 3,
        "max_items_by_mode": {
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "magi-2-special",
    "publicId": "magi-2-special",
    "name": "MAGI-2 · 特价按次",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_request",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "21:9"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合电脑、电视",
            "is_default": true,
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "description": "适合短视频平台",
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合社交方图",
            "label": "方形 1:1",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "description": "传统电视比例",
            "label": "横屏 4:3",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          },
          {
            "description": "传统竖版比例",
            "label": "竖屏 3:4",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "description": "电影宽画幅",
            "label": "宽银幕 21:9",
            "label_en": "21:9 Cinematic widescreen",
            "value": "21:9"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "audios": {
        "affects_l2": false,
        "description": "参考音频 (声音 / 音色参考), 每段至少 2 秒. prompt 用 @音频1 起引用.",
        "label": {
          "en": "Reference audio",
          "zh": "参考音频"
        },
        "max_combined_items": 20,
        "max_items": 5,
        "max_items_by_mode": {
          "first-frame": 0,
          "text-to-video": 0
        },
        "min_duration_sec": 2,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "12",
        "description": "视频时长 4-30 秒，按条计价，时长不影响价格。实际价格以下单时的估价为准。",
        "enum": [
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20",
          "21",
          "22",
          "23",
          "24",
          "25",
          "26",
          "27",
          "28",
          "29",
          "30"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "label": "4秒",
            "label_en": "4s",
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "value": "11"
          },
          {
            "is_default": true,
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "value": "19"
          },
          {
            "label": "20秒",
            "label_en": "20s",
            "value": "20"
          },
          {
            "label": "21秒",
            "label_en": "21s",
            "value": "21"
          },
          {
            "label": "22秒",
            "label_en": "22s",
            "value": "22"
          },
          {
            "label": "23秒",
            "label_en": "23s",
            "value": "23"
          },
          {
            "label": "24秒",
            "label_en": "24s",
            "value": "24"
          },
          {
            "label": "25秒",
            "label_en": "25s",
            "value": "25"
          },
          {
            "label": "26秒",
            "label_en": "26s",
            "value": "26"
          },
          {
            "label": "27秒",
            "label_en": "27s",
            "value": "27"
          },
          {
            "label": "28秒",
            "label_en": "28s",
            "value": "28"
          },
          {
            "label": "29秒",
            "label_en": "29s",
            "value": "29"
          },
          {
            "label": "30秒",
            "label_en": "30s",
            "value": "30"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "首帧 / 参考图片. prompt 用 @图片1 起引用. 不传则纯文生.",
        "label": {
          "en": "Reference images",
          "zh": "参考图片"
        },
        "max_combined_items": 20,
        "max_items": 10,
        "max_items_by_mode": {
          "first-frame": 1,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯文生 / first-frame=首帧图生视频 (1 张图作首帧) / reference=参考生 (≥2 张参考图, 可带 1 段参考视频或音频; 单图恒当首帧)。",
        "enum": [
          "text-to-video",
          "first-frame",
          "reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯文字直接生成",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "第 1 张图是首帧, 视频从这张图开始",
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "2 张及以上参考图融合 (单图当首帧)",
            "label": "参考生",
            "label_en": "Reference to video",
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "1080p",
        "description": "视频清晰度 (当前线路为 1080P 单档).",
        "enum": [
          "1080p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "is_default": true,
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "参考视频 (画面风格 / 动作 / 运镜参考), 每段至少 2 秒. prompt 用 @视频1 起引用.",
        "label": {
          "en": "Reference video",
          "zh": "参考视频"
        },
        "max_combined_items": 20,
        "max_items": 5,
        "max_items_by_mode": {
          "first-frame": 0,
          "text-to-video": 0
        },
        "min_duration_sec": 2,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "veo-4-omni",
    "publicId": "vo-4-omni",
    "name": "VO-4 Omni",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "16:9",
        "description": "支持 16:9 / 9:16 画幅。",
        "enum": [
          "16:9",
          "9:16"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "is_default": true,
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "3",
        "description": "视频时长（秒）。部分时长仅在特定线路可用，系统会自动适配。",
        "enum": [
          "4",
          "6",
          "8",
          "10",
          "3",
          "5",
          "7",
          "9"
        ],
        "label": {
          "en": "Duration",
          "zh": "时长"
        },
        "options": [
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference"
              ]
            },
            "label": "4秒",
            "label_en": "4s",
            "lane_coverage": {
              "supported": 2,
              "total": 6
            },
            "value": "4"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference"
              ]
            },
            "label": "6秒",
            "label_en": "6s",
            "lane_coverage": {
              "supported": 4,
              "total": 6
            },
            "value": "6"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference"
              ]
            },
            "label": "8秒",
            "label_en": "8s",
            "lane_coverage": {
              "supported": 4,
              "total": 6
            },
            "value": "8"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "is_default": true,
            "label": "3秒",
            "label_en": "3s",
            "lane_coverage": {
              "supported": 1,
              "total": 6
            },
            "value": "3"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "5秒",
            "label_en": "5s",
            "lane_coverage": {
              "supported": 1,
              "total": 6
            },
            "value": "5"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "7秒",
            "label_en": "7s",
            "lane_coverage": {
              "supported": 1,
              "total": 6
            },
            "value": "7"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "9秒",
            "label_en": "9s",
            "lane_coverage": {
              "supported": 1,
              "total": 6
            },
            "value": "9"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "images": {
        "affects_l2": false,
        "description": "上传参考图 / 底稿。传公网可访问的 http(s) URL, 或 data URL (data:image/...;base64,..., 平台会先转存为公网地址再发给厂商); 单图传字符串, 多图传数组。单张体积与尺寸上限见本字段 max_bytes / max_edge_px。",
        "lane_coverage": {
          "supported": 5,
          "total": 6
        },
        "localized_description": {
          "en": "Reference image(s) / base image. Pass a publicly reachable http(s) URL or a data URL (data:image/...;base64,...; the platform stores it and sends the vendor a public URL). Use a string for one image, an array for several. Per-image size limits: see this field's max_bytes / max_edge_px."
        },
        "max_bytes": 5242880,
        "max_items": 7,
        "max_items_by_mode": {
          "extend": 0,
          "first-frame": 7,
          "first-last": 7,
          "reference": 7,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯 prompt / first-frame=首帧图生视频 / first-last=首尾帧过渡 / reference=多图参考融合 / extend=视频延长 (上传一段 ≤12 秒视频, 原片原样保留, 接着往后续写约 8~10 秒; 时长不用选, 画幅跟随原视频)。",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference",
          "extend"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "上传首帧+尾帧, 生成两者之间的过渡",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 3,
              "total": 6
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "label": "参考生",
            "label_en": "Reference to video",
            "lane_coverage": {
              "supported": 5,
              "total": 6
            },
            "value": "reference"
          },
          {
            "description": "上传一段 ≤12 秒视频, 原片保留并接着往后续写约 8~10 秒",
            "label": "视频延长",
            "label_en": "Video extend (keeps the clip, adds ~8–10s)",
            "lane_coverage": {
              "supported": 1,
              "total": 6
            },
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "720p",
        "description": "视频分辨率。",
        "enum": [
          "720p",
          "1080p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "is_default": true,
            "label": "720p",
            "value": "720p"
          },
          {
            "available_when": {
              "aspect_ratio": [
                "16:9"
              ],
              "mode": [
                "text-to-video",
                "first-frame",
                "first-last",
                "reference"
              ]
            },
            "description": "仅横屏 16:9",
            "label": "1080p",
            "lane_coverage": {
              "supported": 4,
              "total": 6
            },
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "affects_l2": false,
        "description": "视频延长用的源视频 (1 段, ≤12 秒, ≤12MB, ≤1920×1080)。成片 = 原视频 + 约 8~10 秒续写, 画幅跟随原视频。",
        "duration_tolerance_sec": 0,
        "label": {
          "en": "Source video",
          "zh": "源视频"
        },
        "lane_coverage": {
          "supported": 1,
          "total": 6
        },
        "max_bytes": 12582912,
        "max_edge_px": 1920,
        "max_items": 1,
        "max_items_by_mode": {
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "reference": 0,
          "text-to-video": 0
        },
        "max_total_duration_sec": 12,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "omni-flash-1-2",
    "publicId": "gm-omni-flash-1-2",
    "name": "Omni Flash 1.2",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "16:9",
        "description": "支持 16:9 / 9:16 画幅。编辑 / 延长时画幅跟随源视频。",
        "enum": [
          "16:9",
          "9:16"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "is_default": true,
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference",
            "extend"
          ]
        },
        "default": "3",
        "description": "视频时长（秒）, 按秒计费。首尾帧最长 10 秒; 延长模式下是新增部分的时长 (3–10 秒)。",
        "enum": [
          "3",
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15"
        ],
        "label": {
          "en": "Duration",
          "zh": "时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "3秒",
            "label_en": "3s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "3"
          },
          {
            "label": "4秒",
            "label_en": "4s",
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "11秒",
            "label_en": "11s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "11"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "12秒",
            "label_en": "12s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "12"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "13秒",
            "label_en": "13s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "13"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "label": "14秒",
            "label_en": "14s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "14"
          },
          {
            "available_when": {
              "mode": [
                "text-to-video",
                "first-frame",
                "reference"
              ]
            },
            "description": "最长",
            "label": "15秒",
            "label_en": "15s",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "15"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "description": "上传参考图 / 底稿。传公网可访问的 http(s) URL, 或 data URL (data:image/...;base64,..., 平台会先转存为公网地址再发给厂商); 单图传字符串, 多图传数组。单张体积与尺寸上限见本字段 max_bytes / max_edge_px。",
        "exclusive_with_by_mode": {
          "reference": [
            "videos"
          ]
        },
        "localized_description": {
          "en": "Reference image(s) / base image. Pass a publicly reachable http(s) URL or a data URL (data:image/...;base64,...; the platform stores it and sends the vendor a public URL). Use a string for one image, an array for several. Per-image size limits: see this field's max_bytes / max_edge_px."
        },
        "max_bytes": 5242880,
        "max_items": 10,
        "max_items_by_mode": {
          "edit": 0,
          "extend": 0,
          "first-frame": 1,
          "first-last": 2,
          "reference": 10,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯 prompt / first-frame=首帧图生视频 / first-last=首尾帧过渡 / reference=多图参考融合（最多 10 张）, 部分线路也收参考视频 (与参考图二选一) / edit=视频编辑（上传 1 段 ≤15 秒视频 + 文字说要改什么, 成片时长跟随原视频, 按原视频秒数计费, 时长参数不起作用）/ extend=视频延长（上传 1 段 ≤15 秒视频, 原片保留并在片尾接着往后生成; 时长选的是**新增部分** 3–10 秒, 只按新增秒数计费）。",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference",
          "edit",
          "extend"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "label": "文生视频",
            "label_en": "Text to video",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "text-to-video"
          },
          {
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "上传首帧+尾帧, 生成两者之间的过渡",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "最多 10 张参考图融合, 或改用参考视频",
            "label": "参考生",
            "label_en": "Reference to video",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "reference"
          },
          {
            "description": "上传 1 段 ≤15 秒视频 + 用文字说要改什么, 时长跟随原视频",
            "label": "视频编辑",
            "label_en": "Video edit",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "ref_min_videos": 1,
            "value": "edit"
          },
          {
            "description": "上传 1 段 ≤15 秒视频, 原片保留并接着往后生成; 时长选的是新增部分",
            "label": "视频延长",
            "label_en": "Video extend",
            "lane_coverage": {
              "supported": 2,
              "total": 5
            },
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "360p",
        "description": "360P / 720P / 1080P / 4K。1080P 与 4K 为厂商上采样输出。",
        "enum": [
          "360p",
          "720p",
          "1080p",
          "4k"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "description": "最省",
            "is_default": true,
            "label": "360P",
            "lane_coverage": {
              "supported": 4,
              "total": 5
            },
            "value": "360p"
          },
          {
            "label": "720P",
            "value": "720p"
          },
          {
            "description": "上采样",
            "label": "1080P",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "1080p"
          },
          {
            "description": "上采样, 最贵",
            "label": "4K",
            "lane_coverage": {
              "supported": 3,
              "total": 5
            },
            "value": "4k"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "accept_formats": [
          "mp4",
          "mov",
          "webm"
        ],
        "affects_l2": false,
        "available_when": {
          "mode": [
            "reference",
            "edit",
            "extend"
          ]
        },
        "description": "参考生: 参考视频 (段数与每段最长时长见上传提示, 与参考图二选一)。视频编辑 / 视频延长: 源视频 (1 段, ≤15 秒, ≤64MB, MP4 / MOV / WebM), 编辑成片时长跟随源视频, 延长成片 = 原视频 + 新增部分。",
        "duration_tolerance_sec": 0,
        "exclusive_with_by_mode": {
          "reference": [
            "images"
          ]
        },
        "label": {
          "en": "Reference / source video",
          "zh": "参考视频 / 源视频"
        },
        "lane_coverage": {
          "supported": 2,
          "total": 5
        },
        "max_bytes": 67108864,
        "max_clip_duration_sec_by_mode": {
          "reference": 3
        },
        "max_items": 3,
        "max_items_by_mode": {
          "edit": 1,
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "reference": 3,
          "text-to-video": 0
        },
        "max_total_duration_sec": 15,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "flux-3-video",
    "publicId": "fx-3-video",
    "name": "FX-3 Video",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "text-to-video",
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "default": "16:9",
        "description": "7 种画面比例, 或「自动」由模型按提示词与图片挑选。续写时画面跟随源视频。",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "21:9",
          "2:1",
          "adaptive"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "is_default": true,
            "label": "16:9 横屏",
            "label_en": "16:9 Landscape",
            "value": "16:9"
          },
          {
            "label": "9:16 竖屏",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "label": "1:1 方形",
            "label_en": "1:1 Square",
            "value": "1:1"
          },
          {
            "label": "4:3 横屏",
            "label_en": "4:3 Landscape",
            "value": "4:3"
          },
          {
            "label": "3:4 竖屏",
            "label_en": "3:4 Portrait",
            "value": "3:4"
          },
          {
            "label": "21:9 宽银幕",
            "label_en": "21:9 Cinematic widescreen",
            "value": "21:9"
          },
          {
            "label": "2:1 宽屏",
            "label_en": "2:1 Widescreen",
            "value": "2:1"
          },
          {
            "description": "由模型按提示词与图片挑选比例",
            "label": "自动",
            "label_en": "Auto",
            "value": "adaptive"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "5",
        "description": "视频时长（秒）, 按秒计费。续写时是新生成部分的时长。",
        "enum": [
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16",
          "17",
          "18",
          "19",
          "20"
        ],
        "label": {
          "en": "Duration",
          "zh": "时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "label": "16秒",
            "label_en": "16s",
            "value": "16"
          },
          {
            "label": "17秒",
            "label_en": "17s",
            "value": "17"
          },
          {
            "label": "18秒",
            "label_en": "18s",
            "value": "18"
          },
          {
            "label": "19秒",
            "label_en": "19s",
            "value": "19"
          },
          {
            "description": "最长",
            "label": "20秒",
            "label_en": "20s",
            "value": "20"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "generate_audio": {
        "affects_l2": false,
        "default": true,
        "description": "同步生成视频原声 (人声/环境音/音效)。关闭则出静音片, 价格不变。",
        "label": {
          "en": "Generate audio",
          "zh": "生成音频"
        },
        "required": false,
        "type": "bool",
        "ui_widget": "switch"
      },
      "images": {
        "affects_l2": false,
        "available_when": {
          "mode": [
            "first-frame",
            "first-last",
            "reference"
          ]
        },
        "description": "上传参考图 / 底稿。传公网可访问的 http(s) URL, 或 data URL (data:image/...;base64,..., 平台会先转存为公网地址再发给厂商); 单图传字符串, 多图传数组。单张体积与尺寸上限见本字段 max_bytes / max_edge_px。",
        "localized_description": {
          "en": "Reference image(s) / base image. Pass a publicly reachable http(s) URL or a data URL (data:image/...;base64,...; the platform stores it and sends the vendor a public URL). Use a string for one image, an array for several. Per-image size limits: see this field's max_bytes / max_edge_px."
        },
        "max_bytes": 10485760,
        "max_items": 10,
        "max_items_by_mode": {
          "extend": 0,
          "first-frame": 1,
          "first-last": 2,
          "reference": 10,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯 prompt / first-frame=首帧图生视频（1 张）/ first-last=首尾帧过渡（2 张）/ reference=多关键帧（3–10 张图按上传顺序排成关键帧: 第 1 张是开头、最后 1 张是结尾、中间均匀分布）/ extend=视频续写（上传 1 段 mp4 视频, 接着往后生成; 续写按更高的续写单价计费）。",
        "enum": [
          "text-to-video",
          "first-frame",
          "first-last",
          "reference",
          "extend"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "is_default": true,
            "label": "首帧",
            "label_en": "First frame",
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "上传首帧+尾帧, 生成两者之间的过渡",
            "label": "首尾帧",
            "label_en": "First & last frame",
            "ref_min": 2,
            "value": "first-last"
          },
          {
            "description": "3–10 张图按上传顺序排成关键帧: 第 1 张开头、最后 1 张结尾、中间均匀分布",
            "label": "多关键帧",
            "label_en": "Keyframes",
            "value": "reference"
          },
          {
            "description": "上传 1 段 mp4 视频, 接着往后生成; 按续写单价计费",
            "label": "视频续写",
            "label_en": "Video continuation",
            "ref_min_videos": 1,
            "value": "extend"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "quality": {
        "affects_l2": true,
        "default": "standard",
        "description": "standard=正式版 / draft=样片 (约 1/3 价的低清预览, 只有 720P; 满意后在结果上点「生成正式版」, 沿用样片的提示词、素材和时长出 720P 或 1080P 成片, 按正式版另行计费)。",
        "enum": [
          "standard",
          "draft"
        ],
        "label": {
          "en": "Quality",
          "zh": "画质"
        },
        "options": [
          {
            "is_default": true,
            "label": "正式版",
            "label_en": "Final",
            "value": "standard"
          },
          {
            "description": "约 1/3 价的低清预览, 仅 720P; 满意后可生成正式版",
            "label": "样片",
            "label_en": "Draft",
            "value": "draft"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "720p",
        "description": "720P (约 1280×704) / 1080P (约 1920×1088)。草稿档只有 720P。",
        "enum": [
          "720p",
          "1080p"
        ],
        "enum_values_by_quality": {
          "draft": [
            "720p"
          ],
          "standard": [
            "1080p",
            "720p"
          ]
        },
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "is_default": true,
            "label": "720P",
            "value": "720p"
          },
          {
            "available_when": {
              "quality": [
                "standard"
              ]
            },
            "label": "1080P",
            "value": "1080p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "videos": {
        "accept_formats": [
          "mp4"
        ],
        "affects_l2": false,
        "available_when": {
          "mode": [
            "extend"
          ]
        },
        "description": "视频续写用的源视频 (1 段 mp4)。成片接着源视频往后生成。",
        "label": {
          "en": "Video to extend",
          "zh": "续写源视频"
        },
        "max_bytes": 67108864,
        "max_items": 1,
        "max_items_by_mode": {
          "extend": 1,
          "first-frame": 0,
          "first-last": 0,
          "reference": 0,
          "text-to-video": 0
        },
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      }
    }
  },
  {
    "model": "viduq4",
    "publicId": "viduq4",
    "name": "Vidu Q4",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "9:16",
        "description": "画面比例 (只在参考生模式生效; 首帧模式跟随图片).",
        "enum": [
          "9:16",
          "16:9"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "画面比例"
        },
        "options": [
          {
            "description": "适合短视频平台",
            "is_default": true,
            "label": "竖屏 9:16",
            "label_en": "9:16 Portrait",
            "value": "9:16"
          },
          {
            "description": "适合电脑、电视",
            "label": "横屏 16:9",
            "label_en": "16:9 Landscape",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "16:9"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": true,
        "default": "3",
        "description": "视频时长 3-16 秒 (部分线路 4 秒起), 实际价格以下单时的估价为准。",
        "enum": [
          "3",
          "4",
          "5",
          "6",
          "7",
          "8",
          "9",
          "10",
          "11",
          "12",
          "13",
          "14",
          "15",
          "16"
        ],
        "label": {
          "en": "Duration",
          "zh": "视频时长"
        },
        "options": [
          {
            "is_default": true,
            "label": "3秒",
            "label_en": "3s",
            "value": "3"
          },
          {
            "label": "4秒",
            "label_en": "4s",
            "value": "4"
          },
          {
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "6秒",
            "label_en": "6s",
            "value": "6"
          },
          {
            "label": "7秒",
            "label_en": "7s",
            "value": "7"
          },
          {
            "label": "8秒",
            "label_en": "8s",
            "value": "8"
          },
          {
            "label": "9秒",
            "label_en": "9s",
            "value": "9"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "value": "10"
          },
          {
            "label": "11秒",
            "label_en": "11s",
            "value": "11"
          },
          {
            "label": "12秒",
            "label_en": "12s",
            "value": "12"
          },
          {
            "label": "13秒",
            "label_en": "13s",
            "value": "13"
          },
          {
            "label": "14秒",
            "label_en": "14s",
            "value": "14"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "value": "15"
          },
          {
            "description": "最长时长",
            "label": "16秒",
            "label_en": "16s",
            "value": "16"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "上传参考图 / 底稿。传公网可访问的 http(s) URL, 或 data URL (data:image/...;base64,..., 平台会先转存为公网地址再发给厂商); 单图传字符串, 多图传数组。单张体积与尺寸上限见本字段 max_bytes / max_edge_px。",
        "localized_description": {
          "en": "Reference image(s) / base image. Pass a publicly reachable http(s) URL or a data URL (data:image/...;base64,...; the platform stores it and sends the vendor a public URL). Use a string for one image, an array for several. Per-image size limits: see this field's max_bytes / max_edge_px."
        },
        "max_bytes": 52428800,
        "max_items": 2,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": true,
        "default": "reference",
        "description": "first-frame=首帧图生 (1 张图当首帧) / reference=参考生 (参考图主体融合).",
        "enum": [
          "first-frame",
          "reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "上传 1 张图作为视频首帧",
            "label": "首帧",
            "label_en": "First frame",
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "以参考图中的主体生成视频",
            "is_default": true,
            "label": "参考生",
            "label_en": "Reference to video",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": true,
        "default": "540p",
        "description": "视频清晰度, 越高消耗越多 (2K / 4K 仅部分线路).",
        "enum": [
          "540p",
          "720p",
          "1080p",
          "2k",
          "4k"
        ],
        "label": {
          "en": "Resolution",
          "zh": "清晰度"
        },
        "options": [
          {
            "description": "标准清晰度, 速度快",
            "is_default": true,
            "label": "540P",
            "value": "540p"
          },
          {
            "label": "720P 高清",
            "label_en": "720p HD",
            "value": "720p"
          },
          {
            "label": "1080P 超清",
            "label_en": "1080p Ultra HD",
            "value": "1080p"
          },
          {
            "description": "仅部分线路",
            "label": "2K",
            "value": "2k"
          },
          {
            "description": "仅部分线路",
            "label": "4K",
            "lane_coverage": {
              "supported": 1,
              "total": 3
            },
            "value": "4k"
          }
        ],
        "required": true,
        "type": "enum",
        "ui_widget": "dropdown"
      }
    }
  },
  {
    "model": "happyhorse-1-1",
    "publicId": "happyhorse-1-1",
    "name": "HappyHorse 1.1",
    "type": "video",
    "vision": false,
    "available": true,
    "billingMode": "fixed_amount",
    "billingUnit": "per_second",
    "paramSchema": {
      "aspect_ratio": {
        "affects_l2": false,
        "default": "16:9",
        "description": "画幅比例 9 档（16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 4:5 / 5:4 / 9:21 / 21:9），按所选比例重排像素而非加黑边。首帧图生（first-frame）模式画幅跟随参考图，此参数不生效。",
        "enum": [
          "16:9",
          "9:16",
          "1:1",
          "4:3",
          "3:4",
          "4:5",
          "5:4",
          "9:21",
          "21:9"
        ],
        "label": {
          "en": "Aspect ratio",
          "zh": "宽高比"
        },
        "options": [
          {
            "description": "横屏",
            "is_default": true,
            "label": "16:9",
            "value": "16:9"
          },
          {
            "description": "竖屏",
            "label": "9:16",
            "value": "9:16"
          },
          {
            "description": "方形",
            "label": "1:1",
            "value": "1:1"
          },
          {
            "description": "传统横屏",
            "label": "4:3",
            "value": "4:3"
          },
          {
            "description": "传统竖屏",
            "label": "3:4",
            "value": "3:4"
          },
          {
            "description": "竖版",
            "label": "4:5",
            "value": "4:5"
          },
          {
            "description": "横版",
            "label": "5:4",
            "value": "5:4"
          },
          {
            "description": "超宽竖屏",
            "label": "9:21",
            "value": "9:21"
          },
          {
            "description": "超宽横屏",
            "label": "21:9",
            "value": "21:9"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "count": {
        "affects_l2": false,
        "default": 1,
        "description": "一次生成的视频数量（1-50）。",
        "label": {
          "en": "Count",
          "zh": "生成数量"
        },
        "max": 50,
        "min": 1,
        "required": false,
        "type": "int",
        "ui_widget": "input"
      },
      "duration": {
        "affects_l2": false,
        "default": "3",
        "description": "视频时长 5~15 秒（部分线路按秒真交付；其余线路忽略时长恒出约 5 秒）。按视频时间计费。",
        "enum": [
          "3",
          "5",
          "10",
          "15"
        ],
        "label": {
          "en": "Duration (s)",
          "zh": "时长（秒）"
        },
        "options": [
          {
            "is_default": true,
            "label": "3秒",
            "label_en": "3s",
            "value": "3"
          },
          {
            "description": "默认时长",
            "label": "5秒",
            "label_en": "5s",
            "value": "5"
          },
          {
            "label": "10秒",
            "label_en": "10s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "10"
          },
          {
            "label": "15秒",
            "label_en": "15s",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "15"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      },
      "images": {
        "affects_l2": false,
        "description": "上传参考图 / 底稿。传公网可访问的 http(s) URL, 或 data URL (data:image/...;base64,..., 平台会先转存为公网地址再发给厂商); 单图传字符串, 多图传数组。单张体积与尺寸上限见本字段 max_bytes / max_edge_px。",
        "localized_description": {
          "en": "Reference image(s) / base image. Pass a publicly reachable http(s) URL or a data URL (data:image/...;base64,...; the platform stores it and sends the vendor a public URL). Use a string for one image, an array for several. Per-image size limits: see this field's max_bytes / max_edge_px."
        },
        "max_bytes": 20971520,
        "max_items": 9,
        "max_items_by_mode": {
          "first-frame": 9,
          "reference": 9,
          "text-to-video": 0
        },
        "min_edge_px": 300,
        "required": false,
        "type": "upload",
        "ui_widget": "upload"
      },
      "mode": {
        "affects_l2": false,
        "default": "first-frame",
        "description": "text-to-video=纯 prompt / first-frame=首帧图生(单图) / reference=参考生(1-9 图)。按模式路由到对应上游 SKU，原生音频。",
        "enum": [
          "text-to-video",
          "first-frame",
          "reference"
        ],
        "label": {
          "en": "Mode",
          "zh": "生成模式"
        },
        "options": [
          {
            "description": "纯 prompt",
            "label": "文生视频",
            "label_en": "Text to video",
            "value": "text-to-video"
          },
          {
            "description": "单图首帧 i2v",
            "is_default": true,
            "label": "图生视频（首帧）",
            "label_en": "Image to video (first frame)",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "ref_min": 1,
            "value": "first-frame"
          },
          {
            "description": "1-9 图参考 r2v",
            "label": "参考生",
            "label_en": "Reference to video",
            "lane_coverage": {
              "supported": 2,
              "total": 3
            },
            "value": "reference"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "radio"
      },
      "resolution": {
        "affects_l2": false,
        "default": "720p",
        "description": "视频分辨率 720P / 1080P（部分线路忽略该参数恒出 1080P；影响计费）。",
        "enum": [
          "1080p",
          "720p"
        ],
        "label": {
          "en": "Resolution",
          "zh": "分辨率"
        },
        "options": [
          {
            "description": "超清",
            "label": "1080P",
            "value": "1080p"
          },
          {
            "description": "高清",
            "is_default": true,
            "label": "720P",
            "value": "720p"
          }
        ],
        "required": false,
        "type": "enum",
        "ui_widget": "dropdown"
      }
    }
  }
];

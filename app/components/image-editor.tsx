import React, { useRef, useState, useEffect } from "react";
import styles from "./image-editor.module.scss";
import { IconButton } from "./button";
import { Modal } from "./ui-lib";
import ConfirmIcon from "../icons/confirm.svg";
import CancelIcon from "../icons/cancel.svg";
import ReturnIcon from "../icons/return.svg";
import Locale from "../locales";

// 添加工具类型枚举
enum DrawingTool {
  Brush = "brush",
  Line = "line",
  Arrow = "arrow",
  Rectangle = "rectangle",
  Circle = "circle",
  Eraser = "eraser",
}

// 添加翻转图标的样式封装组件
const FlippedIcon = ({ icon }: { icon: React.ReactNode }) => (
  <div style={{ transform: "scaleX(-1)" }}>{icon}</div>
);

const DRAWING_COLORS = [
  "#FF0000",
  "#00FF00",
  "#0000FF",
  "#FFFF00",
  "#FF00FF",
  "#00FFFF",
  "#000000",
  "#FFFFFF",
];
const BRUSH_SIZES = [2, 5, 10, 20];

type EditorProps = {
  imageUrl: string;
  title?: string;
  markupOnly?: boolean;
  onClose: () => void;
  onSave: (url: string) => void;
};
type Point = { x: number; y: number };
type Stroke = {
  tool: DrawingTool;
  points: Point[];
  color: string;
  width: number;
};

export function ImageEditor(props: EditorProps) {
  return useImageEditorView(props);
}

function useImageEditorView(props: EditorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const [color, setColor] = useState("#FF0000");
  const [brushSize, setBrushSize] = useState(5);
  const [selectedTool, setSelectedTool] = useState(DrawingTool.Brush);
  const prevBrushSizeRef = useRef(5);
  const [history, setHistory] = useState<Stroke[]>([]);
  const [redoStack, setRedoStack] = useState<Stroke[]>([]);
  const current = useRef<Stroke>();
  const original = useRef<HTMLImageElement>();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const frame = useRef<number>();
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx || !canvas) return;
    ctxRef.current = ctx;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      original.current = image;
      canvas.style.backgroundImage =
        "url(" + JSON.stringify(props.imageUrl) + ")";
      canvas.style.backgroundSize = "100% 100%";
      setReady(true);
    };
    image.onerror = () => setFailed(true);
    image.src = props.imageUrl;
    return () => {
      image.onload = null;
      image.onerror = null;
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    };
  }, [props.imageUrl]);

  // Keep one transparent layer and a compact stroke history. Only encode on save.
  const paint = (stroke: Stroke) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const { points, tool, color, width } = stroke;
    const first = points[0],
      last = points[points.length - 1];
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    switch (tool) {
      case DrawingTool.Line:
        drawLine(first.x, first.y, last.x, last.y);
        break;
      case DrawingTool.Arrow:
        drawArrow(first.x, first.y, last.x, last.y);
        break;
      case DrawingTool.Rectangle:
        drawRectangle(first.x, first.y, last.x, last.y);
        break;
      case DrawingTool.Circle:
        drawCircle(first.x, first.y, last.x, last.y);
        break;
      default:
        if (tool === DrawingTool.Eraser)
          ctx.globalCompositeOperation = "destination-out";
        ctx.beginPath();
        ctx.moveTo(first.x, first.y);
        for (const point of points) ctx.lineTo(point.x, point.y);
        ctx.stroke();
    }
    ctx.restore();
  };
  const redraw = (strokes: Stroke[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    ctxRef.current?.clearRect(0, 0, canvas.width, canvas.height);
    strokes.forEach(paint);
  };
  const undo = () => {
    const last = history.at(-1);
    if (!last) return;
    const next = history.slice(0, -1);
    setHistory(next);
    setRedoStack([...redoStack, last]);
    redraw(next);
  };
  const redo = () => {
    const last = redoStack.at(-1);
    if (!last) return;
    setHistory([...history, last]);
    setRedoStack(redoStack.slice(0, -1));
    paint(last);
  };
  const coords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * el.width) / rect.width,
      y: ((e.clientY - rect.top) * el.height) / rect.height,
    };
  };
  const startDrawing = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!ready || !e.isPrimary || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    current.current = {
      tool: selectedTool,
      width: brushSize,
      color,
      points: [coords(e)],
    };
  };
  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = current.current;
    if (!stroke || !e.isPrimary) return;
    const point = coords(e);
    if (
      stroke.tool === DrawingTool.Brush ||
      stroke.tool === DrawingTool.Eraser
    ) {
      const previous = stroke.points[stroke.points.length - 1];
      stroke.points.push(point);
      paint({ ...stroke, points: [previous, point] });
      return;
    }
    stroke.points[1] = point;
    if (frame.current === undefined)
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        redraw(history);
        paint(stroke);
      });
  };
  const endDrawing = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = current.current;
    if (!stroke || !event.isPrimary) return;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    current.current = undefined;
    if (event.type === "pointercancel") {
      redraw(history);
      return;
    }
    const next = [...history, stroke];
    redraw(next);
    setHistory(next);
    setRedoStack([]);
  };
  const saveEditedImage = () => {
    const canvas = canvasRef.current;
    if (!canvas || !original.current) return;
    const output = document.createElement("canvas");
    output.width = canvas.width;
    output.height = canvas.height;
    const ctx = output.getContext("2d");
    if (!ctx) return;
    if (!props.markupOnly) ctx.drawImage(original.current, 0, 0);
    ctx.drawImage(canvas, 0, 0);
    props.onSave(output.toDataURL("image/png"));
    props.onClose();
  };

  // 添加绘制函数
  const drawLine = (x1: number, y1: number, x2: number, y2: number) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  const drawArrow = (x1: number, y1: number, x2: number, y2: number) => {
    const ctx = ctxRef.current;
    if (!ctx) return;

    // 绘制直线部分
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // 计算箭头
    const headlen = 15; // 箭头长度
    const angle = Math.atan2(y2 - y1, x2 - x1);

    // 绘制箭头两边
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headlen * Math.cos(angle - Math.PI / 6),
      y2 - headlen * Math.sin(angle - Math.PI / 6),
    );
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headlen * Math.cos(angle + Math.PI / 6),
      y2 - headlen * Math.sin(angle + Math.PI / 6),
    );
    ctx.stroke();
  };

  const drawRectangle = (x1: number, y1: number, x2: number, y2: number) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const width = x2 - x1;
    const height = y2 - y1;
    ctx.beginPath();
    ctx.rect(x1, y1, width, height);
    ctx.stroke();
  };

  const drawCircle = (x1: number, y1: number, x2: number, y2: number) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const radius = Math.sqrt(Math.pow(x2 - x1, 2) + Math.pow(y2 - y1, 2));
    ctx.beginPath();
    ctx.arc(x1, y1, radius, 0, 2 * Math.PI);
    ctx.stroke();
  };

  return (
    <div className="modal-mask">
      <Modal
        title={props.title ?? Locale.ImageEditor.Title}
        onClose={props.onClose}
        actions={[
          <IconButton
            key="undo"
            icon={<ReturnIcon />}
            bordered
            text={Locale.ImageEditor.Undo}
            onClick={undo}
            disabled={history.length === 0}
          />,
          <IconButton
            key="redo"
            icon={<FlippedIcon icon={<ReturnIcon />} />}
            bordered
            text={Locale.ImageEditor.Redo}
            onClick={redo}
            disabled={redoStack.length === 0}
          />,
          <IconButton
            key="cancel"
            icon={<CancelIcon />}
            bordered
            text={Locale.UI.Cancel}
            onClick={props.onClose}
          />,
          <IconButton
            key="save"
            icon={<ConfirmIcon />}
            bordered
            text={Locale.UI.Confirm}
            type="primary"
            disabled={!ready || (!!props.markupOnly && history.length === 0)}
            onClick={saveEditedImage}
          />,
        ]}
      >
        <div className={styles["image-editor-container"]}>
          <div
            className={styles["tools-container"]}
            role="toolbar"
            aria-label={Locale.ImageEditor.Toolbar}
          >
            <div
              className={styles["tools-selector"]}
              role="group"
              aria-label={Locale.ImageEditor.DrawingTools}
            >
              <button
                className={`${styles["tool-option"]} ${
                  selectedTool === DrawingTool.Brush ? styles["selected"] : ""
                }`}
                type="button"
                aria-label={Locale.ImageEditor.Brush}
                aria-pressed={selectedTool === DrawingTool.Brush}
                onClick={() => {
                  if (selectedTool === DrawingTool.Eraser) {
                    setBrushSize(prevBrushSizeRef.current);
                  }
                  setSelectedTool(DrawingTool.Brush);
                }}
                title={Locale.ImageEditor.Brush}
              >
                ✏️
              </button>
              <button
                className={`${styles["tool-option"]} ${
                  selectedTool === DrawingTool.Eraser ? styles["selected"] : ""
                }`}
                type="button"
                aria-label={Locale.ImageEditor.Eraser}
                aria-pressed={selectedTool === DrawingTool.Eraser}
                onClick={() => {
                  if (selectedTool !== DrawingTool.Eraser) {
                    prevBrushSizeRef.current = brushSize;
                  }
                  setSelectedTool(DrawingTool.Eraser);
                  setBrushSize(20); // 设置为最粗的笔刷粗细
                }}
                title={Locale.ImageEditor.Eraser}
              >
                🧼
              </button>
              <button
                className={`${styles["tool-option"]} ${
                  selectedTool === DrawingTool.Line ? styles["selected"] : ""
                }`}
                type="button"
                aria-label={Locale.ImageEditor.Line}
                aria-pressed={selectedTool === DrawingTool.Line}
                onClick={() => {
                  if (selectedTool === DrawingTool.Eraser) {
                    setBrushSize(prevBrushSizeRef.current);
                  }
                  setSelectedTool(DrawingTool.Line);
                }}
                title={Locale.ImageEditor.Line}
              >
                ⁄
              </button>
              <button
                className={`${styles["tool-option"]} ${
                  selectedTool === DrawingTool.Arrow ? styles["selected"] : ""
                }`}
                type="button"
                aria-label={Locale.ImageEditor.Arrow}
                aria-pressed={selectedTool === DrawingTool.Arrow}
                onClick={() => {
                  if (selectedTool === DrawingTool.Eraser) {
                    setBrushSize(prevBrushSizeRef.current);
                  }
                  setSelectedTool(DrawingTool.Arrow);
                }}
                title={Locale.ImageEditor.Arrow}
              >
                →
              </button>
              <button
                className={`${styles["tool-option"]} ${
                  selectedTool === DrawingTool.Rectangle
                    ? styles["selected"]
                    : ""
                }`}
                type="button"
                aria-label={Locale.ImageEditor.Rectangle}
                aria-pressed={selectedTool === DrawingTool.Rectangle}
                onClick={() => {
                  if (selectedTool === DrawingTool.Eraser) {
                    setBrushSize(prevBrushSizeRef.current);
                  }
                  setSelectedTool(DrawingTool.Rectangle);
                }}
                title={Locale.ImageEditor.Rectangle}
              >
                □
              </button>
              <button
                className={`${styles["tool-option"]} ${
                  selectedTool === DrawingTool.Circle ? styles["selected"] : ""
                }`}
                type="button"
                aria-label={Locale.ImageEditor.Circle}
                aria-pressed={selectedTool === DrawingTool.Circle}
                onClick={() => {
                  if (selectedTool === DrawingTool.Eraser) {
                    setBrushSize(prevBrushSizeRef.current);
                  }
                  setSelectedTool(DrawingTool.Circle);
                }}
                title={Locale.ImageEditor.Circle}
              >
                ○
              </button>
            </div>

            <div
              className={styles["color-picker"]}
              role="group"
              aria-label={Locale.ImageEditor.Color}
            >
              {DRAWING_COLORS.map((c) => (
                <button
                  key={c}
                  className={`${styles["color-option"]} ${
                    color === c ? styles["selected"] : ""
                  }`}
                  style={{ backgroundColor: c }}
                  type="button"
                  aria-label={Locale.ImageEditor.ChooseColor(c)}
                  aria-pressed={color === c}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>

            <div
              className={styles["brush-size-picker"]}
              role="group"
              aria-label={Locale.ImageEditor.BrushSize}
            >
              {BRUSH_SIZES.map((s) => (
                <button
                  key={s}
                  className={`${styles["size-option"]} ${
                    brushSize === s ? styles["selected"] : ""
                  }`}
                  type="button"
                  aria-label={Locale.ImageEditor.ChooseBrushSize(s)}
                  aria-pressed={brushSize === s}
                  onClick={() => setBrushSize(s)}
                  style={
                    {
                      "--size-dot": `${s}px`,
                    } as React.CSSProperties
                  }
                >
                  <div className={styles["size-dot"]} />
                </button>
              ))}
            </div>
          </div>
          <div className={styles["canvas-container"]}>
            {failed && (
              <p role="alert">
                {Locale.Chat.Attachments.Reader.ImageLoadFailed}
              </p>
            )}
            <canvas
              ref={canvasRef}
              onPointerDown={startDrawing}
              onPointerMove={draw}
              onPointerUp={endDrawing}
              onPointerCancel={endDrawing}
              style={{ touchAction: "none" }}
              className={styles["editor-canvas"]}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}

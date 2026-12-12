import { fireEvent, render, screen } from "@testing-library/react";
import { ImageEditor } from "../app/components/image-editor";
import Locale from "../app/locales";

jest.mock("../app/icons/confirm.svg", () => {
  const React = require("react");
  return function ConfirmIconMock() {
    return React.createElement("svg", { "data-testid": "confirm-icon" });
  };
});

jest.mock("../app/icons/cancel.svg", () => {
  const React = require("react");
  return function CancelIconMock() {
    return React.createElement("svg", { "data-testid": "cancel-icon" });
  };
});

jest.mock("../app/icons/return.svg", () => {
  const React = require("react");
  return function ReturnIconMock() {
    return React.createElement("svg", { "data-testid": "return-icon" });
  };
});

jest.mock("../app/icons/three-dots.svg", () => {
  const React = require("react");
  return function LoadingIconMock() {
    return React.createElement("svg", { "data-testid": "loading-icon" });
  };
});

jest.mock("../app/icons/close.svg", () => {
  const React = require("react");
  return function CloseIconMock() {
    return React.createElement("svg", { "data-testid": "close-icon" });
  };
});

jest.mock("../app/icons/eye.svg", () => {
  const React = require("react");
  return function EyeIconMock() {
    return React.createElement("svg", { "data-testid": "eye-icon" });
  };
});

jest.mock("../app/icons/eye-off.svg", () => {
  const React = require("react");
  return function EyeOffIconMock() {
    return React.createElement("svg", { "data-testid": "eye-off-icon" });
  };
});

jest.mock("../app/icons/down.svg", () => {
  const React = require("react");
  return function DownIconMock() {
    return React.createElement("svg", { "data-testid": "down-icon" });
  };
});

jest.mock("../app/icons/max.svg", () => {
  const React = require("react");
  return function MaxIconMock() {
    return React.createElement("svg", { "data-testid": "max-icon" });
  };
});

jest.mock("../app/icons/min.svg", () => {
  const React = require("react");
  return function MinIconMock() {
    return React.createElement("svg", { "data-testid": "min-icon" });
  };
});

describe("ImageEditor context", () => {
  beforeEach(() => {
    jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([
    { markupOnly: true, height: 1254, displayHeight: 300 },
    { markupOnly: false, height: 836, displayHeight: 200 },
  ])(
    "maps fitted and zoomed strokes to source pixels (markupOnly=$markupOnly)",
    ({ markupOnly, height, displayHeight }) => {
      const image = document.createElement("img");
      Object.defineProperties(image, {
        naturalWidth: { value: 1254 },
        naturalHeight: { value: height },
      });
      jest.spyOn(window, "Image").mockImplementation(() => image);
      const ctx = {
        save: jest.fn(),
        restore: jest.fn(),
        beginPath: jest.fn(),
        moveTo: jest.fn(),
        lineTo: jest.fn(),
        stroke: jest.fn(),
        clearRect: jest.fn(),
        drawImage: jest.fn(),
      };
      jest
        .mocked(HTMLCanvasElement.prototype.getContext)
        .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
      const encode = jest
        .spyOn(HTMLCanvasElement.prototype, "toDataURL")
        .mockReturnValue("data:image/png;base64,result");
      const onSave = jest.fn();
      const { container } = render(
        <ImageEditor
          imageUrl="data:image/png;base64,test"
          markupOnly={markupOnly}
          onClose={jest.fn()}
          onSave={onSave}
        />,
      );
      fireEvent.load(image);
      const canvas = container.querySelector("canvas")!;
      const viewport = canvas.parentElement!;
      Object.defineProperties(viewport, {
        clientWidth: { value: 300 },
        clientHeight: { value: displayHeight },
        scrollWidth: { value: 600 },
        scrollHeight: { value: displayHeight * 2 },
      });
      canvas.setPointerCapture = jest.fn();
      const rect = canvas.getBoundingClientRect();
      jest.spyOn(canvas, "getBoundingClientRect").mockReturnValue(rect);
      const drag = (x: number, y: number, dx: number, dy: number) => {
        const point = (type: string, clientX: number, clientY: number) => {
          fireEvent(
            canvas,
            Object.assign(
              new MouseEvent(type, { bubbles: true, clientX, clientY }),
              { isPrimary: true, pointerId: 1, pointerType: "touch" },
            ),
          );
        };
        point("pointerdown", x, y);
        point("pointermove", x + dx, y + dy);
        point("pointerup", x + dx, y + dy);
      };
      const zoom = screen.getByRole("button", {
        name: Locale.ImageEditor.ZoomIn,
      });
      const pan = screen.getByRole("button", {
        name: Locale.ImageEditor.PanImage,
      });
      expect(pan).toBeDisabled();
      Object.assign(rect, {
        left: 30,
        top: 50,
        width: 300,
        height: displayHeight,
      });
      drag(130, 150, 100, 50);
      expect(ctx.moveTo).toHaveBeenLastCalledWith(418, 418);
      expect(ctx.lineTo).toHaveBeenLastCalledWith(836, 627);

      ctx.stroke.mockClear();
      fireEvent.click(zoom);
      expect(viewport.scrollLeft).toBe(150);
      expect(viewport.scrollTop).toBe(displayHeight / 2);
      fireEvent.click(pan);
      drag(100, 120, 40, -10);
      expect(viewport.scrollLeft).toBe(110);
      expect(viewport.scrollTop).toBe(displayHeight / 2 + 10);
      expect(ctx.stroke).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole("button", { name: Locale.ImageEditor.Brush }),
      );
      expect(pan).toHaveAttribute("aria-pressed", "false");
      Object.assign(rect, {
        left: 30 - viewport.scrollLeft,
        top: 50 - viewport.scrollTop,
        width: 600,
        height: displayHeight * 2,
      });
      drag(rect.left + 300, rect.top + 200, 100, 100);
      expect(ctx.moveTo).toHaveBeenLastCalledWith(627, 418);
      expect(ctx.lineTo).toHaveBeenLastCalledWith(836, 627);

      fireEvent.click(zoom);
      expect(pan).toBeDisabled();
      fireEvent.click(screen.getByText(Locale.ImageEditor.Undo));
      expect(ctx.moveTo).toHaveBeenLastCalledWith(418, 418);
      fireEvent.click(screen.getByText(Locale.ImageEditor.Redo));
      expect(ctx.moveTo).toHaveBeenLastCalledWith(627, 418);
      expect(canvas).toMatchObject({ width: 1254, height });
      fireEvent.click(screen.getByText(Locale.UI.Confirm));
      expect(ctx.drawImage.mock.calls).toEqual(
        markupOnly
          ? [[canvas, 0, 0]]
          : [
              [image, 0, 0],
              [canvas, 0, 0],
            ],
      );
      expect(encode.mock.contexts[0]).toMatchObject({ width: 1254, height });
      expect(onSave).toHaveBeenCalledWith("data:image/png;base64,result");
    },
  );

  test("uses a contextual title when the image edit entry provides one", () => {
    render(
      <ImageEditor
        imageUrl="data:image/png;base64,test"
        title="编辑第 1 张图片附件"
        onClose={jest.fn()}
        onSave={jest.fn()}
      />,
    );

    expect(screen.getByText("编辑第 1 张图片附件")).toBeInTheDocument();
    expect(
      screen.queryByText(Locale.ImageEditor.Title),
    ).not.toBeInTheDocument();
  });

  test("falls back to the generic image editor title", () => {
    render(
      <ImageEditor
        imageUrl="data:image/png;base64,test"
        onClose={jest.fn()}
        onSave={jest.fn()}
      />,
    );

    expect(screen.getByText(Locale.ImageEditor.Title)).toBeInTheDocument();
  });

  test("exposes Gemini-style grouped editor controls", () => {
    render(
      <ImageEditor
        imageUrl="data:image/png;base64,test"
        title="编辑第 1 张图片附件"
        onClose={jest.fn()}
        onSave={jest.fn()}
      />,
    );

    expect(
      screen.getByRole("toolbar", { name: Locale.ImageEditor.Toolbar }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: Locale.ImageEditor.DrawingTools }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: Locale.ImageEditor.Color }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: Locale.ImageEditor.BrushSize }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: Locale.ImageEditor.Brush }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", {
        name: Locale.ImageEditor.ChooseColor("#FF0000"),
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", {
        name: Locale.ImageEditor.ChooseBrushSize(5),
      }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

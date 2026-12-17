package io.github.danicooper.handydeck;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.hardware.Camera;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.Vibrator;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/** Scannt den Kopplungs-QR-Code aus den Plugin-Einstellungen mit der Rückkamera. */
public class ScanActivity extends Activity implements SurfaceHolder.Callback {

    static final String EXTRA_URL = "url";
    private static final int REQ_CAMERA = 1;

    private SurfaceView surface;
    private TextView hint;
    private Camera camera;
    private int previewW, previewH;
    private boolean surfaceReady;
    private volatile boolean decoding;
    private volatile boolean done;

    private HandlerThread workerThread;
    private Handler worker;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final QRCodeReader reader = new QRCodeReader();
    private final Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        surface = new SurfaceView(this);
        root.addView(surface, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        surface.getHolder().addCallback(this);

        root.addView(new Viewfinder(this), new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        hint = new TextView(this);
        hint.setText("QR-Code aus den Handy-Deck-Einstellungen in den Rahmen halten");
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        hint.setGravity(Gravity.CENTER);
        hint.setShadowLayer(6, 0, 1, Color.BLACK);
        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        hp.topMargin = dp(48);
        hp.leftMargin = hp.rightMargin = dp(24);
        root.addView(hint, hp);

        Button cancel = new Button(this);
        cancel.setText("Abbrechen");
        cancel.setAllCaps(false);
        cancel.setTextColor(Color.WHITE);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0x99000000);
        bg.setCornerRadius(dp(24));
        bg.setStroke(dp(1), 0x66FFFFFF);
        cancel.setBackground(bg);
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(dp(160), dp(48), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        cp.bottomMargin = dp(40);
        root.addView(cancel, cp);
        cancel.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                setResult(RESULT_CANCELED);
                finish();
            }
        });

        setContentView(root);
    }

    @Override
    protected void onResume() {
        super.onResume();
        workerThread = new HandlerThread("qr");
        workerThread.start();
        worker = new Handler(workerThread.getLooper());
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCameraIfReady();
        } else {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
        }
    }

    @Override
    protected void onPause() {
        stopCamera();
        if (workerThread != null) {
            workerThread.quitSafely();
            workerThread = null;
        }
        super.onPause();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode != REQ_CAMERA) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            startCameraIfReady();
        } else {
            hint.setText("Ohne Kamera-Erlaubnis kann nicht gescannt werden.\nDu kannst den Link stattdessen einfügen.");
        }
    }

    // ---------------------------------------------------------------- Oberfläche

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        surfaceReady = true;
        startCameraIfReady();
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        surfaceReady = false;
        stopCamera();
    }

    // ---------------------------------------------------------------- Kamera

    private void startCameraIfReady() {
        if (camera != null || !surfaceReady || done) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        try {
            int id = backCameraId();
            camera = Camera.open(id);
            Camera.CameraInfo info = new Camera.CameraInfo();
            Camera.getCameraInfo(id, info);
            int rotation = displayRotationDegrees();
            int orientation = (info.orientation - rotation + 360) % 360;
            camera.setDisplayOrientation(orientation);

            Camera.Parameters p = camera.getParameters();
            Camera.Size size = choosePreviewSize(p.getSupportedPreviewSizes());
            p.setPreviewSize(size.width, size.height);
            List<String> focus = p.getSupportedFocusModes();
            if (focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                p.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            } else if (focus.contains(Camera.Parameters.FOCUS_MODE_AUTO)) {
                p.setFocusMode(Camera.Parameters.FOCUS_MODE_AUTO);
            }
            camera.setParameters(p);
            previewW = size.width;
            previewH = size.height;

            fitSurface(orientation % 180 != 0);
            camera.setPreviewDisplay(surface.getHolder());
            int bufSize = previewW * previewH * 3 / 2;
            camera.addCallbackBuffer(new byte[bufSize]);
            camera.addCallbackBuffer(new byte[bufSize]);
            camera.setPreviewCallbackWithBuffer(new Camera.PreviewCallback() {
                @Override
                public void onPreviewFrame(byte[] data, Camera cam) {
                    onFrame(data, cam);
                }
            });
            camera.startPreview();
            if (!focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) scheduleAutoFocus();
        } catch (Exception e) {
            stopCamera();
            hint.setText("Kamera konnte nicht gestartet werden.\nDu kannst den Link stattdessen einfügen.");
        }
    }

    private void stopCamera() {
        if (camera == null) return;
        try {
            camera.setPreviewCallbackWithBuffer(null);
            camera.stopPreview();
        } catch (Exception ignored) {
        }
        camera.release();
        camera = null;
        main.removeCallbacksAndMessages(null);
    }

    private void scheduleAutoFocus() {
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (camera == null) return;
                try {
                    camera.autoFocus(null);
                } catch (Exception ignored) {
                }
                scheduleAutoFocus();
            }
        }, 2000);
    }

    private static int backCameraId() {
        Camera.CameraInfo info = new Camera.CameraInfo();
        for (int i = 0; i < Camera.getNumberOfCameras(); i++) {
            Camera.getCameraInfo(i, info);
            if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) return i;
        }
        return 0;
    }

    private int displayRotationDegrees() {
        switch (getWindowManager().getDefaultDisplay().getRotation()) {
            case Surface.ROTATION_90: return 90;
            case Surface.ROTATION_180: return 180;
            case Surface.ROTATION_270: return 270;
            default: return 0;
        }
    }

    /** Möglichst um 1280×720 – scharf genug für QR-Codes, aber schnell auszuwerten. */
    private static Camera.Size choosePreviewSize(List<Camera.Size> sizes) {
        Camera.Size best = sizes.get(0);
        long target = 1280L * 720L;
        long bestDiff = Long.MAX_VALUE;
        for (Camera.Size s : sizes) {
            long diff = Math.abs((long) s.width * s.height - target);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = s;
            }
        }
        return best;
    }

    /** Vorschau ohne Verzerrung bildschirmfüllend zuschneiden. */
    private void fitSurface(boolean rotated) {
        View parent = (View) surface.getParent();
        int vw = parent.getWidth(), vh = parent.getHeight();
        if (vw == 0 || vh == 0) return;
        float pw = rotated ? previewH : previewW;
        float ph = rotated ? previewW : previewH;
        float scale = Math.max(vw / pw, vh / ph);
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) surface.getLayoutParams();
        lp.width = Math.round(pw * scale);
        lp.height = Math.round(ph * scale);
        lp.gravity = Gravity.CENTER;
        surface.setLayoutParams(lp);
    }

    // ---------------------------------------------------------------- Erkennen

    private void onFrame(final byte[] data, final Camera cam) {
        if (done || decoding || worker == null) {
            if (cam != null && !done) cam.addCallbackBuffer(data);
            return;
        }
        decoding = true;
        final int w = previewW, h = previewH;
        worker.post(new Runnable() {
            @Override
            public void run() {
                String text = null;
                try {
                    PlanarYUVLuminanceSource src = new PlanarYUVLuminanceSource(data, w, h, 0, 0, w, h, false);
                    Result r = reader.decode(new BinaryBitmap(new HybridBinarizer(src)), hints);
                    text = r.getText();
                } catch (Exception ignored) {
                    // kein QR-Code im Bild
                } finally {
                    reader.reset();
                }
                final String found = text;
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        decoding = false;
                        if (found != null) handleResult(found);
                        if (!done && camera != null) camera.addCallbackBuffer(data);
                    }
                });
            }
        });
    }

    private void handleResult(String text) {
        String url = MainActivity.normalize(text);
        if (url == null) {
            hint.setText("Das ist kein Handy-Deck-Code.\nBitte den QR-Code aus den Plugin-Einstellungen scannen.");
            return;
        }
        done = true;
        Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        if (vib != null && vib.hasVibrator()) vib.vibrate(40);
        setResult(RESULT_OK, new Intent().putExtra(EXTRA_URL, url));
        finish();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    /** Abgedunkelter Rand mit hellem Rahmen in der Mitte. */
    private static class Viewfinder extends View {
        private final Paint shade = new Paint();
        private final Paint corner = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path hole = new Path();

        Viewfinder(Context c) {
            super(c);
            shade.setColor(0x88000000);
            corner.setColor(Color.WHITE);
            corner.setStyle(Paint.Style.STROKE);
            corner.setStrokeCap(Paint.Cap.ROUND);
            corner.setStrokeWidth(c.getResources().getDisplayMetrics().density * 4);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            float size = Math.min(w, h) * 0.68f;
            float l = (w - size) / 2, t = (h - size) / 2, r = l + size, b = t + size;
            float rad = size * 0.06f;
            hole.reset();
            hole.setFillType(Path.FillType.EVEN_ODD);
            hole.addRect(0, 0, w, h, Path.Direction.CW);
            hole.addRoundRect(new RectF(l, t, r, b), rad, rad, Path.Direction.CW);
            canvas.drawPath(hole, shade);
            float len = size * 0.14f;
            canvas.drawLine(l, t + len, l, t + rad, corner);
            canvas.drawLine(l + rad, t, l + len, t, corner);
            canvas.drawLine(r - len, t, r - rad, t, corner);
            canvas.drawLine(r, t + rad, r, t + len, corner);
            canvas.drawLine(l, b - len, l, b - rad, corner);
            canvas.drawLine(l + rad, b, l + len, b, corner);
            canvas.drawLine(r - len, b, r - rad, b, corner);
            canvas.drawLine(r, b - rad, r, b - len, corner);
        }
    }
}

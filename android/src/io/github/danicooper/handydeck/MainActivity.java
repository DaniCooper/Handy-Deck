package io.github.danicooper.handydeck;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Vibrator;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/**
 * Handy-Deck für Android: zeigt das Deck des OpenDeck-Plugins im Vollbild an,
 * hält den Bildschirm wach und vibriert beim Tippen.
 */
public class MainActivity extends Activity {

    private static final String PREFS = "handydeck";
    private static final String KEY_URL = "deckUrl";
    private static final int REQ_SCAN = 1;

    private WebView webView;
    private String deckUrl;

    // ---------------------------------------------------------------- Lebenszyklus

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String fromIntent = linkFromIntent(getIntent());
        if (fromIntent != null) saveUrl(fromIntent);

        deckUrl = prefs().getString(KEY_URL, null);
        if (deckUrl != null) showDeck();
        else showSetup(null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String link = linkFromIntent(intent);
        if (link != null) {
            saveUrl(link);
            deckUrl = link;
            Toast.makeText(this, "Mit Handy-Deck gekoppelt", Toast.LENGTH_SHORT).show();
            showDeck();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_SCAN || resultCode != RESULT_OK || data == null) return;
        String link = normalize(data.getStringExtra(ScanActivity.EXTRA_URL));
        if (link == null) return;
        saveUrl(link);
        deckUrl = link;
        Toast.makeText(this, "Mit Handy-Deck gekoppelt", Toast.LENGTH_SHORT).show();
        showDeck();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        hideSystemBars();
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null) {
            showMenu();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    // ---------------------------------------------------------------- Kopplung

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void saveUrl(String url) {
        prefs().edit().putString(KEY_URL, url).apply();
    }

    /** Liest einen Deck-Link aus handydeck://connect?u=… oder einem direkt geöffneten http-Link. */
    private static String linkFromIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return null;
        Uri data = intent.getData();
        if ("handydeck".equals(data.getScheme())) return normalize(data.getQueryParameter("u"));
        return normalize(data.toString());
    }

    /** Akzeptiert nur http(s)-Links mit Zugangscode (?t=…). */
    static String normalize(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.startsWith("handydeck://")) {
            return normalize(Uri.parse(s).getQueryParameter("u"));
        }
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s;
        Uri u = Uri.parse(s);
        if (u.getHost() == null || u.getHost().isEmpty()) return null;
        String token = u.getQueryParameter("t");
        if (token == null || token.isEmpty()) return null;
        return s;
    }

    // ---------------------------------------------------------------- Einrichtung

    private void showSetup(String error) {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = dp(28);
        box.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Handy-Deck");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView hint = new TextView(this);
        hint.setText("Öffne am PC die Handy-Deck-Einstellungen (OpenDeck → Plugins → Zahnrad) "
                + "und scanne dort den QR-Code.");
        hint.setTextColor(0xFFB0B0B0);
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        hint.setLineSpacing(0, 1.2f);
        hint.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams hp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hp.topMargin = dp(16);
        box.addView(hint, hp);

        Button scan = new Button(this);
        scan.setText("QR-Code scannen");
        scan.setAllCaps(false);
        scan.setTextColor(Color.WHITE);
        scan.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        GradientDrawable scanBg = new GradientDrawable();
        scanBg.setColor(0xFF5B9BFF);
        scanBg.setCornerRadius(dp(12));
        scan.setBackground(scanBg);
        LinearLayout.LayoutParams sp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(56));
        sp.topMargin = dp(24);
        box.addView(scan, sp);
        scan.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startActivityForResult(new Intent(MainActivity.this, ScanActivity.class), REQ_SCAN);
            }
        });

        TextView or = new TextView(this);
        or.setText("oder den Link einfügen:");
        or.setTextColor(0xFF808080);
        or.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        or.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams op = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        op.topMargin = dp(28);
        box.addView(or, op);

        final EditText input = new EditText(this);
        input.setHint("http://192.168.0.…:8765/?t=…");
        input.setHintTextColor(0xFF666666);
        input.setTextColor(Color.WHITE);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImeOptions(EditorInfo.IME_ACTION_GO);
        GradientDrawable field = new GradientDrawable();
        field.setColor(0xFF1C1C1C);
        field.setCornerRadius(dp(10));
        field.setStroke(dp(1), 0xFF333333);
        input.setBackground(field);
        input.setPadding(dp(14), dp(12), dp(14), dp(12));
        String saved = prefs().getString(KEY_URL, null);
        if (saved != null) input.setText(saved);
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ip.topMargin = dp(8);
        box.addView(input, ip);

        final TextView err = new TextView(this);
        err.setTextColor(0xFFFF8A8A);
        err.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        err.setGravity(Gravity.CENTER);
        if (error != null) err.setText(error);
        LinearLayout.LayoutParams ep = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        ep.topMargin = dp(8);
        box.addView(err, ep);

        Button connect = new Button(this);
        connect.setText("Verbinden");
        connect.setAllCaps(false);
        connect.setTextColor(Color.WHITE);
        connect.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        GradientDrawable btn = new GradientDrawable();
        btn.setColor(0xFF2C2C2C);
        btn.setCornerRadius(dp(10));
        connect.setBackground(btn);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
        bp.topMargin = dp(12);
        box.addView(connect, bp);

        final Runnable go = new Runnable() {
            @Override
            public void run() {
                String link = normalize(input.getText().toString());
                if (link == null) {
                    err.setText("Das ist kein gültiger Handy-Deck-Link (er muss „?t=…“ enthalten).");
                    return;
                }
                saveUrl(link);
                deckUrl = link;
                showDeck();
            }
        };
        connect.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                go.run();
            }
        });
        input.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                go.run();
                return true;
            }
        });

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.BLACK);
        FrameLayout center = new FrameLayout(this);
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(
                Math.min(dp(520), getResources().getDisplayMetrics().widthPixels),
                ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        center.addView(box, cp);
        scroll.addView(center, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(scroll);
    }

    // ---------------------------------------------------------------- Deck

    private void showDeck() {
        if (webView != null) {
            webView.loadUrl(deckUrl);
            hideSystemBars();
            return;
        }
        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setUserAgentString(s.getUserAgentString() + " HandyDeckApp/1.1");

        webView.addJavascriptInterface(new Bridge(), "HandyDeckApp");
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setHapticFeedbackEnabled(false);
        webView.setLongClickable(false);
        webView.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View v) {
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri target = Uri.parse(url);
                Uri deck = Uri.parse(deckUrl);
                if (sameServer(target, deck)) return false;
                // Fremde Links im Browser öffnen
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, target));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline(view, String.valueOf(error.getDescription()));
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onReceivedError(WebView view, int code, String description, String failingUrl) {
                if (failingUrl != null && failingUrl.equals(view.getUrl())) showOffline(view, description);
            }
        });

        setContentView(webView);
        hideSystemBars();
        webView.loadUrl(deckUrl);
    }

    private static boolean sameServer(Uri a, Uri b) {
        return a != null && b != null
                && a.getHost() != null && a.getHost().equals(b.getHost())
                && a.getPort() == b.getPort();
    }

    /** Ersatzseite, wenn der PC nicht erreichbar ist – versucht es alle 3 Sekunden erneut. */
    private void showOffline(WebView view, String reason) {
        String url = deckUrl.replace("\\", "\\\\").replace("\"", "\\\"");
        String html = "<!DOCTYPE html><html><head><meta name=viewport content='width=device-width,initial-scale=1'>"
                + "<style>html,body{margin:0;height:100%;background:#000;color:#bbb;font-family:sans-serif;"
                + "display:flex;align-items:center;justify-content:center;text-align:center}"
                + "h1{font-size:20px;color:#eee;margin:0 0 8px}p{margin:4px 16px;font-size:14px}"
                + ".d{width:10px;height:10px;border-radius:50%;background:#5b9bff;display:inline-block;margin:14px 4px 0;"
                + "animation:p 1.2s infinite}.d:nth-child(2){animation-delay:.2s}.d:nth-child(3){animation-delay:.4s}"
                + "@keyframes p{0%,100%{opacity:.2}50%{opacity:1}}</style></head><body><div>"
                + "<h1>PC nicht erreichbar</h1><p>Läuft OpenDeck, und ist das Handy im selben WLAN?</p>"
                + "<p style='color:#666'>Zurück-Taste: Menü</p>"
                + "<div><span class=d></span><span class=d></span><span class=d></span></div></div>"
                + "<script>setTimeout(function(){location.replace(\"" + url + "\")},3000)</script>"
                + "</body></html>";
        view.loadDataWithBaseURL(deckUrl, html, "text/html", "utf-8", deckUrl);
    }

    private void showMenu() {
        new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setTitle("Handy-Deck")
                .setItems(new CharSequence[]{"Neu laden", "Mit anderem PC verbinden", "App beenden"},
                        new DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(DialogInterface d, int which) {
                                if (which == 0) {
                                    webView.clearCache(true);
                                    webView.loadUrl(deckUrl);
                                } else if (which == 1) {
                                    showSetup(null);
                                } else {
                                    finishAndRemoveTask();
                                }
                            }
                        })
                .setOnDismissListener(new DialogInterface.OnDismissListener() {
                    @Override
                    public void onDismiss(DialogInterface d) {
                        hideSystemBars();
                    }
                })
                .show();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        if (webView == null) return;
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    // ---------------------------------------------------------------- Brücke zur Webseite

    private class Bridge {
        @JavascriptInterface
        public void vibrate(int ms) {
            Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vib != null && vib.hasVibrator()) vib.vibrate(Math.max(1, Math.min(ms, 200)));
        }

        @JavascriptInterface
        public String version() {
            return "1.1";
        }
    }
}

package com.tomecifra.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import android.widget.FrameLayout;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Locale;

import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String START_URL = "https://appassets.androidplatform.net/assets/index.html";
    private static final int REQ_MIC = 1;
    private static final int REQ_FILE = 2;

    private WebView web;
    private PermissionRequest pendingPermission;
    private ValueCallback<Uri[]> fileCallback;
    private Uri photoUri;
    private Runnable sairDaTelaCheia;
    private MidiManager midi;
    private MidiDevice midiDevice;
    private MidiOutputPort midiPort;
    private boolean midiAbrindo;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#0c0e12"));
        getWindow().setNavigationBarColor(Color.parseColor("#0c0e12"));

        // Serve os arquivos do app em https:// para o microfone (getUserMedia) e o fetch funcionarem.
        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0c0e12"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);

        web.addJavascriptInterface(new Ponte(), "GaloApp");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            // Links de fora do app (YouTube, busca) abrem no app do YouTube ou no navegador.
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (!request.isForMainFrame() || "appassets.androidplatform.net".equals(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) { }
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            // Tela cheia do vídeo do YouTube.
            private View fullView;
            private CustomViewCallback fullCallback;

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullView != null) { callback.onCustomViewHidden(); return; }
                fullView = view;
                fullCallback = callback;
                sairDaTelaCheia = this::onHideCustomView;
                ((FrameLayout) getWindow().getDecorView()).addView(view,
                        new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }

            @Override
            public void onHideCustomView() {
                if (fullView == null) return;
                ((FrameLayout) getWindow().getDecorView()).removeView(fullView);
                fullView = null;
                sairDaTelaCheia = null;
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                fullCallback.onCustomViewHidden();
                fullCallback = null;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        grantAudio(request);
                    } else {
                        pendingPermission = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                photoUri = null;

                // Traduz o "accept" da página (ex.: ".pdf,image/*") para tipos que o Android entende.
                LinkedHashSet<String> mimes = new LinkedHashSet<>();
                for (String raw : params.getAcceptTypes()) {
                    if (raw == null) continue;
                    for (String t : raw.split(",")) {
                        t = t.trim().toLowerCase(Locale.ROOT);
                        if (t.isEmpty()) continue;
                        if (t.contains("/")) mimes.add(t);
                        else if (t.equals(".pdf")) mimes.add("application/pdf");
                        else if (t.equals(".json")) mimes.add("application/json");
                        else if (t.equals(".txt")) mimes.add("text/plain");
                        else { mimes.add("text/*"); mimes.add("application/octet-stream"); }
                    }
                }
                boolean wantsImage = false, wantsAudio = false;
                for (String m : mimes) {
                    if (m.startsWith("image/")) wantsImage = true;
                    if (m.startsWith("audio/")) wantsAudio = true;
                }

                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType(mimes.size() == 1 ? mimes.iterator().next() : "*/*");
                if (mimes.size() > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
                if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }

                ArrayList<Intent> extra = new ArrayList<>();
                if (wantsImage) {
                    // Opção de tirar a foto da folha na hora, em tamanho cheio (para a leitura da cifra).
                    try {
                        File dir = new File(getCacheDir(), "fotos");
                        dir.mkdirs();
                        File f = new File(dir, "folha-" + System.currentTimeMillis() + ".jpg");
                        photoUri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".arquivos", f);
                        Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                        cam.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
                        cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        if (cam.resolveActivity(getPackageManager()) != null) extra.add(cam);
                        else photoUri = null;
                    } catch (Exception e) {
                        photoUri = null;
                    }
                }
                if (wantsAudio && params.isCaptureEnabled()) {
                    Intent rec = new Intent(MediaStore.Audio.Media.RECORD_SOUND_ACTION);
                    if (rec.resolveActivity(getPackageManager()) != null) extra.add(rec);
                }

                String title = wantsImage ? "Escolher foto" : mimes.contains("application/pdf") ? "Escolher arquivo" : wantsAudio ? "Escolher áudio" : "Escolher arquivo";
                Intent chooser = Intent.createChooser(pick, title);
                if (!extra.isEmpty()) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, extra.toArray(new Intent[0]));
                try {
                    startActivityForResult(chooser, REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            web.loadUrl(START_URL);
        }
    }

    /** O que a aba Tocar pode pedir ao celular. */
    private class Ponte {
        @JavascriptInterface
        public void ligarMidi() {
            runOnUiThread(MainActivity.this::procurarTeclado);
        }

        @JavascriptInterface
        public void deitar(boolean sim) {
            runOnUiThread(() -> setRequestedOrientation(sim
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT));
        }
    }

    // Teclado musical ligado por cabo USB (o WebView não tem Web MIDI, por isso passa por aqui).
    private void procurarTeclado() {
        if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_MIDI)) { avisarTeclado(""); return; }
        if (midi == null) {
            midi = (MidiManager) getSystemService(MIDI_SERVICE);
            if (midi == null) { avisarTeclado(""); return; }
            midi.registerDeviceCallback(new MidiManager.DeviceCallback() {
                @Override
                public void onDeviceAdded(MidiDeviceInfo info) { if (midiDevice == null) abrirTeclado(info); }

                @Override
                public void onDeviceRemoved(MidiDeviceInfo info) {
                    if (midiDevice != null && midiDevice.getInfo().getId() == info.getId()) { fecharTeclado(); avisarTeclado(""); }
                }
            }, new Handler(Looper.getMainLooper()));
        }
        if (midiDevice != null) { avisarTeclado(nomeTeclado(midiDevice.getInfo())); return; }
        for (MidiDeviceInfo info : midi.getDevices()) if (abrirTeclado(info)) return;
        avisarTeclado("");
    }

    private boolean abrirTeclado(MidiDeviceInfo info) {
        if (midiAbrindo || info.getOutputPortCount() == 0) return false;
        midiAbrindo = true;
        midi.openDevice(info, device -> {
            midiAbrindo = false;
            if (device == null) { avisarTeclado(""); return; }
            midiPort = device.openOutputPort(0);
            if (midiPort == null) {
                try { device.close(); } catch (IOException ignored) { }
                avisarTeclado("");
                return;
            }
            midiDevice = device;
            midiPort.connect(new Notas());
            avisarTeclado(nomeTeclado(info));
        }, new Handler(Looper.getMainLooper()));
        return true;
    }

    private void fecharTeclado() {
        try { if (midiPort != null) midiPort.close(); } catch (IOException ignored) { }
        try { if (midiDevice != null) midiDevice.close(); } catch (IOException ignored) { }
        midiPort = null;
        midiDevice = null;
    }

    private static String nomeTeclado(MidiDeviceInfo info) {
        String n = info.getProperties().getString(MidiDeviceInfo.PROPERTY_NAME);
        return n == null || n.isEmpty() ? "teclado" : n;
    }

    private void avisarTeclado(String nome) {
        web.evaluateJavascript("window.galoMidiEstado&&galoMidiEstado(" + JSONObject.quote(nome) + ")", null);
    }

    /** Separa os bytes que chegam do teclado em mensagens de nota. */
    private class Notas extends MidiReceiver {
        private int status, d1 = -1;

        @Override
        public void onSend(byte[] msg, int offset, int count, long timestamp) {
            for (int i = offset; i < offset + count; i++) {
                int b = msg[i] & 0xff;
                if (b >= 0xf8) continue;                                // relógio e afins, no meio de tudo
                if (b >= 0x80) { status = b < 0xf0 ? b : 0; d1 = -1; continue; }
                int tipo = status >> 4;
                if (status == 0 || tipo == 0xc || tipo == 0xd) continue; // sysex, troca de timbre, pressão
                if (d1 < 0) { d1 = b; continue; }
                final int s = status, p = d1, v = b;
                d1 = -1;
                if (tipo == 8 || tipo == 9) {
                    runOnUiThread(() -> web.evaluateJavascript("window.galoMidi&&galoMidi(" + s + "," + p + "," + v + ")", null));
                }
            }
        }
    }

    @Override
    protected void onDestroy() {
        fecharTeclado();
        super.onDestroy();
    }

    private void grantAudio(PermissionRequest request) {
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
                request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                return;
            }
        }
        request.deny();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQ_MIC && pendingPermission != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                grantAudio(pendingPermission);
            } else {
                pendingPermission.deny();
            }
            pendingPermission = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE && fileCallback != null) {
            Uri[] result = null;
            boolean picked = data != null && (data.getData() != null || (data.getClipData() != null && data.getClipData().getItemCount() > 0));
            if (resultCode == RESULT_OK && !picked && photoUri != null) {
                // Veio da câmera: a foto foi gravada no arquivo que passamos.
                result = new Uri[]{photoUri};
            } else if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                    int n = data.getClipData().getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(result);
            fileCallback = null;
            photoUri = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (sairDaTelaCheia != null) sairDaTelaCheia.run();
        else if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}

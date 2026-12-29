package com.cqdong.aiji;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.Arrays;
import java.util.Comparator;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

/** Only accepts the rendered PNG. Never accepts a path, URI or a record id from JS. */
@CapacitorPlugin(name = "QuoteImage")
public class QuoteImagePlugin extends Plugin {
    private static final String MIME = "image/png";

    private byte[] png(PluginCall call) throws IOException {
        String data = call.getString("data");
        if (data == null || data.length() > 10_000_000) throw new IOException();
        byte[] bytes = Base64.decode(data, Base64.DEFAULT);
        if (bytes.length < 8 || bytes[0] != (byte) 137 || bytes[1] != 80 ||
            bytes[2] != 78 || bytes[3] != 71 || bytes[4] != 13 || bytes[5] != 10 ||
            bytes[6] != 26 || bytes[7] != 10) throw new IOException();
        return bytes;
    }

    private File cache() {
        return new File(getContext().getCacheDir(), "quote-images");
    }

    @Override
    public void load() {
        bridge.execute(this::prune);
    }

    private void prune() {
        File[] files = cache().listFiles();
        if (files == null) return;
        // Grant recipients enough time to open streams, but bound private cache growth.
        Arrays.sort(files, Comparator.comparingLong(File::lastModified).reversed());
        long cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000L;
        for (int i = 0; i < files.length; i++) {
            if (i >= 15 || files[i].lastModified() < cutoff) files[i].delete();
        }
    }

    private File stage(PluginCall call) throws IOException {
        File dir = cache();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        prune();
        byte[] data = png(call);
        File file = new File(dir, "AiJi-" + UUID.randomUUID() + ".png");
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(data); }
        catch (IOException e) { file.delete(); throw e; }
        // Capacitor saves call options in the activity Bundle. Never put a PNG there.
        call.getData().remove("data");
        call.getData().put("staged", file.getName());
        return file;
    }

    @PluginMethod
    public void share(PluginCall call) {
        try {
            File file = stage(call);
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND).setType(MIME)
                .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(ClipData.newRawUri("AiJi", uri));
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(Intent.createChooser(send, null));
                    call.resolve(); // Opening the chooser does not imply delivery.
                } catch (RuntimeException e) { file.delete(); call.reject("SHARE_FAILED"); }
            });
        } catch (Exception e) { call.reject("SHARE_FAILED"); }
    }

    @PluginMethod
    public void save(PluginCall call) {
        String name = "AiJi-" + System.currentTimeMillis() + ".png";
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // The document picker works without broad storage permissions.
            Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(MIME).putExtra(Intent.EXTRA_TITLE, name);
            try {
                File file = stage(call);
                getActivity().runOnUiThread(() -> {
                    try { startActivityForResult(call, create, "onCreateDocument"); }
                    catch (RuntimeException e) { file.delete(); call.reject("SAVE_FAILED"); }
                });
            } catch (Exception e) { call.reject("SAVE_FAILED"); }
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        Uri uri = null;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, MIME);
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/AiJi");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException();
            try (OutputStream stream = resolver.openOutputStream(uri)) {
                if (stream == null) throw new IOException();
                stream.write(png(call));
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            if (resolver.update(uri, values, null, null) == 0) throw new IOException();
            call.resolve();
        } catch (Exception e) {
            if (uri != null) {
                try { resolver.delete(uri, null, null); } catch (RuntimeException ignored) {}
            }
            call.reject("SAVE_FAILED");
        }
    }

    @ActivityCallback
    private void onCreateDocument(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String name = call.getString("staged", "");
        if (!name.matches("AiJi-[0-9a-f-]{36}[.]png")) { call.reject("SAVE_FAILED"); return; }
        File file = new File(cache(), name);
        bridge.execute(() -> {
            try {
                if (result.getResultCode() != Activity.RESULT_OK) {
                    JSObject response = new JSObject();
                    response.put("cancelled", true);
                    call.resolve(response);
                    return;
                }
                Uri uri = result.getData() == null ? null : result.getData().getData();
                if (uri == null || !"content".equals(uri.getScheme())) throw new IOException();
                try (FileInputStream input = new FileInputStream(file);
                     OutputStream output = getContext().getContentResolver().openOutputStream(uri)) {
                    if (output == null) throw new IOException();
                    byte[] buffer = new byte[32768];
                    int count;
                    while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                }
                call.resolve();
            } catch (Exception e) { call.reject("SAVE_FAILED"); }
            finally { file.delete(); }
        });
    }
}

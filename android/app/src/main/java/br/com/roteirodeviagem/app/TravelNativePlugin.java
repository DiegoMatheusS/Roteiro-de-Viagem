package br.com.roteirodeviagem.app;

import android.Manifest;
import android.content.Intent;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.provider.Settings;
import android.net.Uri;
import android.location.LocationManager;
import android.os.Build;
import android.webkit.CookieManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.ActivityResult;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.common.api.ApiException;
import java.net.URL;
import java.net.HttpURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name="TravelNative", permissions={
  @Permission(alias="location", strings={Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}),
  @Permission(alias="notifications", strings={Manifest.permission.POST_NOTIFICATIONS})
})
public class TravelNativePlugin extends Plugin {
  private final ExecutorService io=Executors.newFixedThreadPool(3);
  private final ExecutorService policeIo=Executors.newFixedThreadPool(2);
  /** Recálculo de rota durante a navegação: fila própria, para não esperar
   * atrás de alertas, fotos e outras chamadas lentas no pool geral. */
  private final ExecutorService routeIo=Executors.newFixedThreadPool(2);
  @Override protected void handleOnDestroy() { io.shutdown(); policeIo.shutdown(); routeIo.shutdown(); }
  private String origin() throws Exception {
    String origin = getConfig().getString("apiOrigin", "");
    URL url = new URL(origin);
    if (!url.getProtocol().equals("https") || !url.getPath().isEmpty() && !url.getPath().equals("/") || url.getUserInfo()!=null || url.getQuery()!=null || url.getRef()!=null) throw new Exception("Configure RDV_API_URL com a origem HTTPS do servidor e gere o app novamente.");
    return origin.replaceAll("/+$", "");
  }
  @PluginMethod public void request(PluginCall call) {
    String path = call.getString("path", ""), method = call.getString("method", "GET");
    boolean policeRoute = ("/sos/police-route".equals(path) || "/sos/nearest-police".equals(path)) && "POST".equals(method);
    boolean navigationRoute = ("/routes/itinerary".equals(path) || "/routes/adjust".equals(path)) && "POST".equals(method);
    ExecutorService executor = policeRoute ? policeIo : navigationRoute ? routeIo : io;
    try { executor.execute(() -> {
      HttpURLConnection connection = null;
      try {
        String base = origin();
        if (!path.startsWith("/") || path.startsWith("//") || path.contains("..") || !method.matches("GET|POST|PUT|PATCH|DELETE")) throw new Exception("Solicitação inválida.");
        URL url = new URL(base + "/api" + path); connection = (HttpURLConnection)url.openConnection();
        boolean checkingUpdate = method.equals("GET") && path.startsWith("/android/update?");
        connection.setInstanceFollowRedirects(false);
        if (policeRoute) {
          connection.setConnectTimeout(2000);
          connection.setReadTimeout(5000);
        } else if (navigationRoute) {
          // O planejamento também usa /routes/itinerary; a navegação tem seu
          // próprio limite de 20 s no JS (withRerouteTimeout).
          connection.setConnectTimeout(8000);
          connection.setReadTimeout(30000);
        } else {
          connection.setConnectTimeout(checkingUpdate ? 1500 : 15000);
          connection.setReadTimeout(checkingUpdate ? 1500 : 30000);
        }
        connection.setRequestMethod(method);
        String cookie = CookieManager.getInstance().getCookie(url.toString()); if (cookie != null) connection.setRequestProperty("Cookie", cookie);
        JSArray form = call.getArray("form"); String body = call.getString("body");
        if (form != null && form.length()>0) {
          String boundary="rdv"+java.util.UUID.randomUUID().toString(); ByteArrayOutputStream out = new ByteArrayOutputStream();
          for (int i=0;i<form.length();i++) {
            JSONObject part=form.getJSONObject(i); String name=part.getString("name"); if (!name.matches("[a-zA-Z0-9_]+")) throw new Exception("Campo inválido.");
            String header="--"+boundary+"\r\nContent-Disposition: form-data; name=\""+name+"\"";
            if (part.has("data")) { header += "; filename=\"photo.jpg\"\r\nContent-Type: "+part.optString("mime", "image/jpeg").replaceAll("[^a-zA-Z0-9/.-]", ""); }
            out.write((header+"\r\n\r\n").getBytes(StandardCharsets.UTF_8));
            out.write(part.has("data") ? android.util.Base64.decode(part.getString("data"), android.util.Base64.DEFAULT) : part.optString("value", "").getBytes(StandardCharsets.UTF_8)); out.write("\r\n".getBytes(StandardCharsets.UTF_8));
          }
          out.write(("--"+boundary+"--\r\n").getBytes(StandardCharsets.UTF_8));
          connection.setDoOutput(true); connection.setRequestProperty("Content-Type", "multipart/form-data; boundary="+boundary); connection.getOutputStream().write(out.toByteArray());
        } else if (body!=null) { connection.setDoOutput(true); connection.setRequestProperty("Content-Type", "application/json"); connection.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8)); }
        int status=connection.getResponseCode();
        for (java.util.Map.Entry<String,java.util.List<String>> entry : connection.getHeaderFields().entrySet()) if ("Set-Cookie".equalsIgnoreCase(entry.getKey())) for (String value:entry.getValue()) {
          java.util.concurrent.CountDownLatch saved=new java.util.concurrent.CountDownLatch(1);
          getActivity().runOnUiThread(() -> CookieManager.getInstance().setCookie(base+"/api",value,accepted -> saved.countDown()));
          if(!saved.await(5,java.util.concurrent.TimeUnit.SECONDS)) throw new Exception("Não foi possível salvar a sessão do aplicativo.");
        }
        CookieManager.getInstance().flush();
        ByteArrayOutputStream bytes=new ByteArrayOutputStream(); InputStream stream=status>=400 ? connection.getErrorStream() : connection.getInputStream();
        if (stream!=null) { byte[] buffer=new byte[8192]; int read; while((read=stream.read(buffer))!=-1) { bytes.write(buffer,0,read); if(bytes.size()>4000000) throw new Exception("Resposta muito grande."); } stream.close(); }
        JSObject result=new JSObject(); result.put("status",status); result.put("body",Boolean.TRUE.equals(call.getBoolean("binary",false)) ? android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP) : bytes.toString("UTF-8")); call.resolve(result);
      } catch(Exception error) { call.reject(error.getMessage()); }
      finally { if(connection!=null) connection.disconnect(); }
    }); } catch (java.util.concurrent.RejectedExecutionException closed) {
      // A queued bridge call can arrive after the Activity destroyed this plugin.
      call.reject("A tela foi encerrada. Tente novamente.");
    }
  }
  static boolean preciseLocationGranted(Context context) { return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED; }
  private boolean permissions(PluginCall call) {
    if (getPermissionState("location")!=PermissionState.GRANTED) { requestPermissionForAlias("location",call,"locationResult"); return false; }
    if (Build.VERSION.SDK_INT>=33 && getPermissionState("notifications")!=PermissionState.GRANTED) { requestPermissionForAlias("notifications",call,"notificationResult"); return false; }
    return true;
  }
  @PermissionCallback private void locationResult(PluginCall call) {
    if(!preciseLocationGranted(getContext())) { call.reject("Permita localização precisa para acompanhar a viagem."); return; }
    if (call.getMethodName().equals("setConvoy")) setConvoy(call); else startTracking(call);
  }
  @PermissionCallback private void notificationResult(PluginCall call) { begin(call); }
  private void begin(PluginCall call) {
    try {
      if(!preciseLocationGranted(getContext())) { call.reject("Ative a localização precisa nas permissões do aplicativo."); return; }
      LocationManager manager=(LocationManager)getContext().getSystemService(Context.LOCATION_SERVICE);
      if(!manager.isProviderEnabled(LocationManager.GPS_PROVIDER)) { call.reject("Ative o GPS do celular para acompanhar a viagem."); return; }
      Intent intent=new Intent(getContext(),TravelLocationService.class);
      if(call.getMethodName().equals("setConvoy")) {
        intent.setAction("CONVOY"); intent.putExtra("convoyId",call.getString("convoyId", "")); intent.putExtra("locationToken",call.getString("locationToken", "")); intent.putExtra("origin",origin()); intent.putExtra("cookie",CookieManager.getInstance().getCookie(origin()+"/api"));
      } else { intent.setAction("TRIP"); intent.putExtra("tripId",call.getString("tripId", "")); intent.putExtra("distanceKm",call.getDouble("distanceKm",0.0)); }
      ContextCompat.startForegroundService(getContext(),intent); call.resolve();
    } catch(Exception error) { call.reject(error.getMessage()); }
  }
  @PluginMethod public void startTracking(PluginCall call) {
    String id=call.getString("tripId","");
    if(id.isEmpty() || id.length()>300) {call.reject("Viagem inválida.");return;}
    String stopped=getContext().getSharedPreferences("travel-gps",0).getString("stoppedTripId","");
    if(id.equals(stopped) && !Boolean.TRUE.equals(call.getBoolean("resume",false))) {call.reject("GPS interrompido pela notificação. Toque em tentar novamente para retomá-lo.");return;}
    if(permissions(call)) begin(call);
  }
  @PluginMethod public void stopTracking(PluginCall call) {
    if(TravelLocationService.running) { Intent intent=new Intent(getContext(),TravelLocationService.class).setAction("STOP_TRIP"); getContext().startService(intent); } call.resolve();
  }
  @PluginMethod public void setConvoy(PluginCall call) {
    if(!Boolean.TRUE.equals(call.getBoolean("enabled",false))) {
      if(TravelLocationService.running) getContext().startService(new Intent(getContext(),TravelLocationService.class).setAction("STOP_CONVOY")); call.resolve(); return;
    }
    if(permissions(call)) begin(call);
  }
  @PluginMethod public void diagnostics(PluginCall call) {
    JSObject result=new JSObject();LocationManager manager=(LocationManager)getContext().getSystemService(Context.LOCATION_SERVICE);
    result.put("preciseLocation",preciseLocationGranted(getContext()));result.put("approximateLocation",getContext().checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED);
    result.put("gpsEnabled",manager.isProviderEnabled(LocationManager.GPS_PROVIDER));result.put("notificationsEnabled",androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
    result.put("tracking",TravelLocationService.running);result.put("androidVersion",Build.VERSION.RELEASE);
    try { result.put("appVersion",getContext().getPackageManager().getPackageInfo(getContext().getPackageName(),0).versionName); }catch(Exception ignored) {result.put("appVersion","");}
    try {origin();result.put("apiConfigured",true);}catch(Exception ignored){result.put("apiConfigured",false);}call.resolve(result);
  }
  @PluginMethod public void installedAndroidBuild(PluginCall call) {
    try {
      String packageName = getContext().getPackageName();
      android.content.pm.PackageInfo info = getContext().getPackageManager().getPackageInfo(packageName, 0);
      JSObject result = new JSObject();
      result.put("versionCode", Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode);
      result.put("channel", packageName.endsWith(".debug") ? "debug" : "release");
      call.resolve(result);
    } catch (PackageManager.NameNotFoundException error) {
      call.reject("Não foi possível identificar a versão do aplicativo.");
    }
  }
  @PluginMethod public void openAndroidUpdate(PluginCall call) {
    Uri link = Uri.parse(call.getString("url", ""));
    try {
      if (!"https".equals(link.getScheme()) || link.getHost() == null || link.getUserInfo() != null ||
          (link.getPort() != -1 && link.getPort() != 443)) throw new IllegalArgumentException();
      getActivity().startActivity(new Intent(Intent.ACTION_VIEW, link));
      call.resolve();
    } catch (Exception error) {
      call.reject("Não foi possível abrir o link de atualização.");
    }
  }
  @PluginMethod public void openDeviceSettings(PluginCall call) {
    String section=call.getString("section","app");Intent intent;
    if("location".equals(section))intent=new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
    else if("notifications".equals(section)&&Build.VERSION.SDK_INT>=26)intent=new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,getContext().getPackageName());
    else intent=new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getContext().getPackageName()));
    try { getActivity().startActivity(intent);call.resolve(); }catch(Exception error){call.reject("Não foi possível abrir as configurações do celular.");}
  }
  @PluginMethod public void openExternal(PluginCall call) {
    try {getActivity().startActivity(ExternalActions.intentFor(call.getString("url","")));call.resolve();}catch(Exception error){call.reject("Não foi possível abrir o contato. Confira os aplicativos instalados.");}
  }
  /** Package + public signing certificate fingerprint are the exact identifiers
   * required by Google Cloud's Android OAuth client. No private signing key is read. */
  private String googleOAuthSigningInfo() {
    try {
      String packageName=getContext().getPackageName();
      android.content.pm.PackageInfo info;
      android.content.pm.Signature cert;
      if(Build.VERSION.SDK_INT>=28) {
        info=getContext().getPackageManager().getPackageInfo(packageName,PackageManager.GET_SIGNING_CERTIFICATES);
        cert=info.signingInfo.getApkContentsSigners()[0];
      } else {
        info=getContext().getPackageManager().getPackageInfo(packageName,PackageManager.GET_SIGNATURES);
        cert=info.signatures[0];
      }
      byte[] hash=java.security.MessageDigest.getInstance("SHA-1").digest(cert.toByteArray());
      StringBuilder sha=new StringBuilder();
      for(byte value:hash){
        if(sha.length()>0)sha.append(':');
        String hex=Integer.toHexString(value&0xff).toUpperCase(java.util.Locale.US);
        if(hex.length()<2)sha.append('0');
        sha.append(hex);
      }
      return " Pacote: "+packageName+". SHA-1: "+sha+".";
    }catch(Exception ignored){return "";}
  }
  @PluginMethod public void signInGoogle(PluginCall call) {
    String clientId=call.getString("clientId","");
    if(clientId==null || clientId.length()>250 || !clientId.endsWith(".apps.googleusercontent.com") || !clientId.matches("[A-Za-z0-9_.-]+")) {
      call.reject("O Google Login ainda não está configurado para este aplicativo.");return;
    }
    try {
      GoogleSignInOptions options=new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
        .requestEmail().requestIdToken(clientId).build();
      GoogleSignInClient client=GoogleSignIn.getClient(getContext(),options);
      // Clear the app's remembered Google account before an explicit sign-in.
      client.signOut().addOnCompleteListener(task -> {
        if (!task.isSuccessful()) {
          call.reject("Não foi possível preparar a seleção da conta Google. Tente novamente.");
          return;
        }
        if (getActivity().isFinishing() || getActivity().isDestroyed()) {
          call.reject("A tela foi encerrada. Tente novamente.");
          return;
        }
        try {
          startActivityForResult(call,client.getSignInIntent(),"googleSignInResult");
        } catch (Exception error) {
          call.reject("Não foi possível abrir a seleção de conta do Google.");
        }
      });
    } catch(Exception error){call.reject("Não foi possível iniciar o login Google: "+error.getMessage());}
  }
  @ActivityCallback public void googleSignInResult(PluginCall call,ActivityResult result) {
    if(call==null)return;
    try {
      GoogleSignInAccount account=GoogleSignIn.getSignedInAccountFromIntent(result.getData()).getResult(ApiException.class);
      if(account==null || account.getIdToken()==null){call.reject("O Google não devolveu uma credencial.");return;}
      JSObject value=new JSObject();value.put("credential",account.getIdToken());call.resolve(value);
    } catch(ApiException error) {
      if(error.getStatusCode()==12501 || error.getStatusCode()==16)call.reject("Login Google cancelado.");
      else if(error.getStatusCode()==10)
        call.reject("Login Google não autorizado (código 10 / DEVELOPER_ERROR)."+googleOAuthSigningInfo()+" Client ID Web solicitado: "+call.getString("clientId","não informado")+". Confirme que este cliente Web e o OAuth Android (pacote + SHA-1 acima) pertencem ao mesmo projeto Google Cloud. Se já estiverem cadastrados, compare os identificadores exatos e a assinatura do APK instalado; não é necessário cadastrar novamente sem identificar a divergência.");
      else call.reject("Falha ao entrar com Google (código "+error.getStatusCode()+"). Confira a configuração OAuth e o SHA-1 da assinatura.");
    } catch(Exception error){call.reject("Não foi possível autenticar com Google.");}
  }
  static final String PRICE_REMINDER_EXTRA="br.com.roteirodeviagem.app.PRICE_REMINDER_ID";
  /** Lembrete de preço (posto, pedágio, diária) como notificação do sistema.
   * O WebView do Android não tem a API Notification do navegador. Resolve
   * {shown:false} se as notificações do app estiverem desligadas. */
  @PluginMethod public void notifyPriceReminder(PluginCall call) {
    String id=call.getString("id",""), title=call.getString("title",""), body=call.getString("body","");
    if(id.isEmpty() || id.length()>200 || title.isEmpty() || title.length()>120 || body.length()>300) { call.reject("Lembrete inválido."); return; }
    Context context=getContext(); JSObject result=new JSObject();
    androidx.core.app.NotificationManagerCompat manager=androidx.core.app.NotificationManagerCompat.from(context);
    if(!manager.areNotificationsEnabled() || Build.VERSION.SDK_INT>=33 && ContextCompat.checkSelfPermission(context,Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) {
      result.put("shown",false); call.resolve(result); return;
    }
    if(Build.VERSION.SDK_INT>=26) ((android.app.NotificationManager)context.getSystemService(Context.NOTIFICATION_SERVICE))
      .createNotificationChannel(new android.app.NotificationChannel("price-reminders","Lembretes de preço",android.app.NotificationManager.IMPORTANCE_DEFAULT));
    Intent open=new Intent(context,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(PRICE_REMINDER_EXTRA,id);
    int code=("price-reminder:"+id).hashCode();
    android.app.Notification notification=new androidx.core.app.NotificationCompat.Builder(context,"price-reminders")
      .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(title).setContentText(body)
      .setStyle(new androidx.core.app.NotificationCompat.BigTextStyle().bigText(body)).setAutoCancel(true)
      .setCategory(androidx.core.app.NotificationCompat.CATEGORY_REMINDER)
      .setContentIntent(android.app.PendingIntent.getActivity(context,code,open,android.app.PendingIntent.FLAG_IMMUTABLE|android.app.PendingIntent.FLAG_UPDATE_CURRENT)).build();
    try { manager.notify(code,notification); result.put("shown",true); }
    catch(SecurityException denied) { result.put("shown",false); }
    call.resolve(result);
  }
  /** Toque na notificação: o app abre o formulário de preço daquele lugar. */
  @Override protected void handleOnNewIntent(Intent intent) {
    super.handleOnNewIntent(intent);
    String id=intent==null?null:intent.getStringExtra(PRICE_REMINDER_EXTRA);
    if(id==null || id.isEmpty()) return;
    intent.removeExtra(PRICE_REMINDER_EXTRA);
    JSObject data=new JSObject(); data.put("id",id);
    notifyListeners("priceReminderOpened",data,true);
  }
  @Override public void load() {
    super.load();
    Intent intent=getActivity()==null?null:getActivity().getIntent();
    String id=intent==null?null:intent.getStringExtra(PRICE_REMINDER_EXTRA);
    if(id!=null && !id.isEmpty()) { intent.removeExtra(PRICE_REMINDER_EXTRA); JSObject data=new JSObject(); data.put("id",id); notifyListeners("priceReminderOpened",data,true); }
  }
  @PluginMethod public void exitApp(PluginCall call) {
    getActivity().runOnUiThread(()->{call.resolve();getActivity().finish();});
  }
  @PluginMethod public void copyText(PluginCall call) {
    String value=call.getString("text","");if(value.length()>10000){call.reject("Mensagem muito grande.");return;}
    getActivity().runOnUiThread(()->{((ClipboardManager)getContext().getSystemService(Context.CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Localização SOS",value));call.resolve();});
  }
  @PluginMethod public void state(PluginCall call) {
    JSObject result=new JSObject(); android.content.SharedPreferences pref=getContext().getSharedPreferences("travel-gps",0);
    result.put("tripId",TravelLocationService.activeTripId); result.put("lastTripId",pref.getString("tripId","")); result.put("stoppedTripId",pref.getString("stoppedTripId","")); result.put("distanceKm",Double.longBitsToDouble(pref.getLong("distance",Double.doubleToLongBits(0)))); result.put("running",TravelLocationService.running); result.put("convoyId",TravelLocationService.activeConvoyId); result.put("stoppedLocationToken",pref.getString("stoppedLocationToken",""));
    if(TravelLocationService.lastPosition!=null) result.put("position",TravelLocationService.lastPosition);
    double deviceHeading=TravelLocationService.deviceHeadingDegrees;
    if(Double.isFinite(deviceHeading))result.put("deviceHeadingDegrees",deviceHeading);
    call.resolve(result);
  }
}

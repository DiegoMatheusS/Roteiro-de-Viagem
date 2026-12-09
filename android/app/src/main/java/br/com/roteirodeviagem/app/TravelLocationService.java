package br.com.roteirodeviagem.app;

import android.Manifest;
import android.app.Service;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.Context;
import android.content.SharedPreferences;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.hardware.GeomagneticField;
import android.os.IBinder;
import android.os.Build;
import android.os.Bundle;
import android.content.pm.PackageManager;
import androidx.core.app.NotificationCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import java.net.URL;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** User-started, visible location service. No boot receiver or automatic background start. */
public class TravelLocationService extends Service implements LocationListener, SensorEventListener {
  public static volatile boolean running=false;
  public static volatile JSObject lastPosition=null;
  /** Bússola do aparelho: independente do rumo calculado pelo deslocamento GPS. */
  public static volatile double deviceHeadingDegrees=Double.NaN;
  public static volatile String activeConvoyId="",activeTripId="";
  /** MainActivity em primeiro plano: aí o próprio app mostra o aviso do comboio. */
  public static volatile boolean appVisible=false;
  /** Alertas do comboio já vistos (participante+tipo+horário) e comboios já sincronizados. */
  private final java.util.Set<String> seenConvoyAlerts=java.util.Collections.synchronizedSet(new java.util.HashSet<>());
  private final java.util.Set<String> knownAlertConvoys=java.util.Collections.synchronizedSet(new java.util.HashSet<>());
  static final long CONVOY_ALERT_FRESH_MS=90_000;
  private volatile String tripId="",convoyId="",locationToken="",origin="",cookie="";
  private double distanceKm=0;
  private Location previous;
  private long lastSend=0;
  /** Quando o último fix do chip GPS foi aceito (relógio monotônico). */
  private long lastGpsFixElapsed=0;
  /** Fix de satélite: precisão máxima para guiar e somar distância. */
  static final float GPS_MAX_ACCURACY_METERS=50f;
  /** Fix de rede/fused (Wi-Fi, celular): só posiciona a seta, sem somar distância. */
  static final float ASSIST_MAX_ACCURACY_METERS=100f;
  /** Com GPS recente, fixes de rede (menos precisos) são ignorados. */
  static final long GPS_PRIORITY_MS=3000;
  private LocationManager manager;
  private SensorManager sensors;
  private Sensor rotationSensor;
  private volatile float declinationDegrees=0;
  private SharedPreferences pref;
  private final ExecutorService io=Executors.newSingleThreadExecutor();
  /** Explicit app exit cancels the same GPS session as the notification action. */
  public static void stopForAppClose(Context context) {
    if(running) context.startService(new Intent(context,TravelLocationService.class).setAction("STOP_ALL"));
    else context.stopService(new Intent(context,TravelLocationService.class));
  }
  private void stopForUser() {
    persist();
    SharedPreferences.Editor stopped=pref.edit();
    if(!locationToken.isEmpty())stopped.putString("stoppedLocationToken",locationToken);
    if(!tripId.isEmpty())stopped.putString("stoppedTripId",tripId);
    stopped.apply();
    revoke();tripId="";activeTripId="";convoyId="";activeConvoyId="";
    previous=null;lastPosition=null;running=false;deviceHeadingDegrees=Double.NaN;
    if(manager!=null)manager.removeUpdates(this);
    if(sensors!=null)sensors.unregisterListener(this);
    stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
  }
  @Override public IBinder onBind(Intent intent) { return null; }
  @Override public void onCreate() {
    super.onCreate(); pref=getSharedPreferences("travel-gps",0); manager=(LocationManager)getSystemService(LOCATION_SERVICE); sensors=(SensorManager)getSystemService(SENSOR_SERVICE);
    rotationSensor=sensors!=null?sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR):null;
    if(Build.VERSION.SDK_INT>=26) ((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(new NotificationChannel("travel-gps","Viagem em andamento",NotificationManager.IMPORTANCE_LOW));
    if(Build.VERSION.SDK_INT>=26) ((NotificationManager)getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(new NotificationChannel("convoy-alerts","Alertas do comboio",NotificationManager.IMPORTANCE_HIGH));
  }
  @Override public int onStartCommand(Intent intent,int flags,int startId) {
    if(intent==null) { stopSelf(); return START_NOT_STICKY; }
    String action=intent.getAction();
    if("STOP_ALL".equals(action)) { stopForUser(); return START_NOT_STICKY; }
    if("STOP_TRIP".equals(action)) { tripId=""; activeTripId=""; previous=null; }
    if("STOP_CONVOY".equals(action)) { pref.edit().putString("stoppedLocationToken",locationToken).apply(); revoke(); convoyId=""; activeConvoyId=""; }
    if("TRIP".equals(action)) {
      String next=intent.getStringExtra("tripId"); if(next==null || next.length()>300) { stopSelf(); return START_NOT_STICKY; }
      if(!next.equals(tripId)) {
        tripId=next; activeTripId=next; previous=null; pref.edit().remove("stoppedTripId").apply();
        distanceKm=Math.max(intent.getDoubleExtra("distanceKm",0), next.equals(pref.getString("tripId","")) ? Double.longBitsToDouble(pref.getLong("distance",Double.doubleToLongBits(0))) : 0);
        persist();
      }
    }
    if("CONVOY".equals(action)) {
      String next=intent.getStringExtra("convoyId"), nextToken=intent.getStringExtra("locationToken");
      if(!java.util.Objects.equals(next,convoyId) || !java.util.Objects.equals(nextToken,locationToken)) { revoke(); lastSend=0; }
      convoyId=next; locationToken=nextToken==null?"":nextToken; activeConvoyId=next==null?"":next; origin=intent.getStringExtra("origin"); cookie=intent.getStringExtra("cookie");
    }
    if(tripId.isEmpty() && (convoyId==null || convoyId.isEmpty())) { stopSelf(); return START_NOT_STICKY; }
    if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED) { stopSelf(); return START_NOT_STICKY; }
    Intent stop=new Intent(this,TravelLocationService.class).setAction("STOP_ALL");
    Intent open=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
    Notification notification=new NotificationCompat.Builder(this,"travel-gps").setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setContentTitle("Roteiro de Viagem").setContentText("GPS ativo durante a viagem. Toque para abrir.").setOngoing(true)
      .setContentIntent(PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT))
      .addAction(0,"Parar GPS",PendingIntent.getService(this,1,stop,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT)).build();
    startForeground(41,notification); running=true;
    if(sensors!=null&&rotationSensor!=null)sensors.registerListener(this,rotationSensor,SensorManager.SENSOR_DELAY_UI);
    try { manager.removeUpdates(this); manager.requestLocationUpdates(LocationManager.GPS_PROVIDER,750,0,this); }
    catch(SecurityException|IllegalArgumentException error) { stopSelf(); return START_NOT_STICKY; }
    requestAssistUpdates();
    return START_NOT_STICKY;
  }
  /** Dentro de casa ou em garagem o provedor só-GPS pode ficar minutos sem fix,
   * enquanto Início/Explorar (fused) já mostram a posição. Assina também o
   * provedor fused (Android 12+) ou o de rede, e aproveita um fix recente. */
  private void requestAssistUpdates() {
    String assist=assistProvider();
    if(assist!=null) {
      try { if(manager.isProviderEnabled(assist)) manager.requestLocationUpdates(assist,1000,0,this); }
      catch(SecurityException|IllegalArgumentException ignored) { /* GPS segue sozinho. */ }
    }
    for(String provider:new String[]{LocationManager.GPS_PROVIDER,assist}) {
      if(provider==null) continue;
      try { Location cached=manager.getLastKnownLocation(provider); if(cached!=null) onLocationChanged(cached); }
      catch(SecurityException|IllegalArgumentException ignored) {}
    }
  }
  private String assistProvider() {
    if(manager==null) return null;
    java.util.List<String> providers=manager.getAllProviders();
    if(Build.VERSION.SDK_INT>=31 && providers.contains(LocationManager.FUSED_PROVIDER)) return LocationManager.FUSED_PROVIDER;
    return providers.contains(LocationManager.NETWORK_PROVIDER)?LocationManager.NETWORK_PROVIDER:null;
  }
  /** Regra pura (testável): aceita o fix para posicionar a seta? */
  static boolean acceptFix(boolean fromGps,boolean hasAccuracy,float accuracy,long nowMillis,long timestampMillis,long sinceLastGpsMillis) {
    if(!isFreshGpsFix(nowMillis,timestampMillis) || !hasAccuracy) return false;
    if(fromGps) return accuracy<=GPS_MAX_ACCURACY_METERS;
    return accuracy<=ASSIST_MAX_ACCURACY_METERS && sinceLastGpsMillis>GPS_PRIORITY_MS;
  }
  private void persist() { if(!tripId.isEmpty()) pref.edit().putString("tripId",tripId).putLong("distance",Double.doubleToLongBits(distanceKm)).apply(); }
  /** Discard cached fixes older than 6 s before tracking, distance or convoy upload. */
  static boolean isFreshGpsFix(long nowMillis,long timestampMillis) {
    long age=nowMillis-timestampMillis;
    return age>=-5000 && age<=6000;
  }
  @Override public void onLocationChanged(Location location) {
    boolean fromGps=LocationManager.GPS_PROVIDER.equals(location.getProvider());
    long elapsed=android.os.SystemClock.elapsedRealtime();
    long sinceGps=lastGpsFixElapsed==0?Long.MAX_VALUE:elapsed-lastGpsFixElapsed;
    if(!acceptFix(fromGps,location.hasAccuracy(),location.getAccuracy(),System.currentTimeMillis(),location.getTime(),sinceGps)) { if(fromGps) previous=null; return; }
    if(fromGps) lastGpsFixElapsed=elapsed;
    JSObject pos=new JSObject(); JSArray coords=new JSArray(); coords.put((Object)location.getLatitude()); coords.put((Object)location.getLongitude());
    pos.put("coords",coords); pos.put("accuracyMeters",location.getAccuracy());
    declinationDegrees=new GeomagneticField((float)location.getLatitude(),(float)location.getLongitude(),(float)location.getAltitude(),location.getTime()).getDeclination(); pos.put("timestamp",location.getTime()); pos.put("speedMetersPerSecond",location.hasSpeed()?location.getSpeed():org.json.JSONObject.NULL); pos.put("headingDegrees",location.hasBearing() && Float.isFinite(location.getBearing()) ? location.getBearing() : org.json.JSONObject.NULL); lastPosition=pos;
    if(location.getAccuracy()>GPS_MAX_ACCURACY_METERS) {
      // Fix grosseiro de rede: mostra a posição, mas não soma distância.
    } else if(!tripId.isEmpty() && previous!=null) {
      double seconds=(location.getTime()-previous.getTime())/1000.0, meters=previous.distanceTo(location);
      if(seconds>0 && seconds<=30 && meters/seconds*3.6<=200 && meters>=Math.max(3,(previous.getAccuracy()+location.getAccuracy())/2)) { distanceKm+=meters/1000; previous=location; persist(); }
      else if(seconds>30 || meters/Math.max(seconds,0.001)*3.6>200) previous=location;
    } else previous=location;
    if(location.getAccuracy()<=GPS_MAX_ACCURACY_METERS && convoyId!=null && !convoyId.isEmpty() && System.currentTimeMillis()-lastSend>=5000) {
      lastSend=System.currentTimeMillis(); String group=convoyId, token=locationToken, targetOrigin=origin, targetCookie=cookie;
      JSObject data=new JSObject(); data.put("enabled",true); data.put("locationToken",token); data.put("coords",coords); data.put("accuracyMeters",location.getAccuracy()); java.text.SimpleDateFormat format=new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",java.util.Locale.US); format.setTimeZone(java.util.TimeZone.getTimeZone("UTC")); data.put("timestamp",format.format(new java.util.Date(location.getTime())));
      io.execute(() -> { int status=send(group,data.toString(),targetOrigin,targetCookie); if((status==401 || status==403 || status==404 || status==409) && group.equals(convoyId) && token.equals(locationToken)) { convoyId=""; activeConvoyId=""; if(tripId.isEmpty()) stopSelf(); } });
    }
  }
  private int send(String group,String data,String targetOrigin,String targetCookie) {
    HttpURLConnection conn=null;
    try {
      URL url=new URL(targetOrigin+"/api/convoys/"+group+"/location"); if(!url.getProtocol().equals("https")) return 400;
      conn=(HttpURLConnection)url.openConnection(); conn.setInstanceFollowRedirects(false); conn.setConnectTimeout(10000); conn.setReadTimeout(10000); conn.setRequestMethod("PUT"); conn.setDoOutput(true);
      if(targetCookie!=null) conn.setRequestProperty("Cookie",targetCookie); conn.setRequestProperty("Content-Type","application/json"); conn.getOutputStream().write(data.getBytes(StandardCharsets.UTF_8)); int status=conn.getResponseCode();
      if(status==200 && data.contains("\"coords\"")) { try(java.io.InputStream in=conn.getInputStream()) { handleConvoyAlerts(group,readAll(in)); } catch(Exception ignored) { /* aviso é opcional */ } }
      return status;
    } catch(Exception error) { return 0; } finally { if(conn!=null) conn.disconnect(); }
  }
  private static String readAll(java.io.InputStream in) throws java.io.IOException {
    java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream(); byte[] buffer=new byte[8192]; int n;
    while((n=in.read(buffer))>0) { out.write(buffer,0,n); if(out.size()>4_000_000) break; }
    return out.toString("UTF-8");
  }
  static String convoyAlertText(String kind) {
    switch(kind) {
      case "fuel": return "está abastecendo";
      case "pause": return "está fazendo uma pausa";
      case "vehicle": return "está com problema no veículo";
      case "accident": return "sofreu um acidente";
      case "food": return "parou para comer";
      case "restroom": return "parou para ir ao banheiro";
      case "traffic": return "está parado no trânsito";
      case "help": return "precisa de ajuda";
      default: return null;
    }
  }
  static long parseIsoMillis(String value) {
    try { java.text.SimpleDateFormat format=new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",java.util.Locale.US); format.setTimeZone(java.util.TimeZone.getTimeZone("UTC")); return format.parse(value).getTime(); }
    catch(Exception error) { return -1; }
  }
  /** Com o app em segundo plano, a resposta do envio de posição traz os alertas dos outros participantes. */
  private void handleConvoyAlerts(String group,String body) throws org.json.JSONException {
    org.json.JSONObject convoy=new org.json.JSONObject(body); String viewer=convoy.optString("viewerId","");
    org.json.JSONArray people=convoy.optJSONArray("participants"); if(people==null) return;
    boolean first=knownAlertConvoys.add(group); long now=System.currentTimeMillis();
    for(int i=0;i<people.length();i++) {
      org.json.JSONObject person=people.optJSONObject(i); if(person==null) continue;
      String id=person.optString("id",""), kind=person.optString("alert",""), at=person.optString("alertAt","");
      String text=convoyAlertText(kind); if(text==null || at.isEmpty() || id.equals(viewer)) continue;
      String key=group+":"+id+":"+kind+":"+at; if(!seenConvoyAlerts.add(key)) continue;
      long when=parseIsoMillis(at); if(when<0 || (first && now-when>CONVOY_ALERT_FRESH_MS) || appVisible) continue;
      String name=person.optString("name","Alguém").trim(); int space=name.indexOf(' '); if(space>0) name=name.substring(0,space);
      Intent open=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
      Notification notification=new NotificationCompat.Builder(this,"convoy-alerts").setSmallIcon(android.R.drawable.ic_dialog_alert)
        .setContentTitle("Comboio").setContentText(name+" "+text).setAutoCancel(true)
        .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setDefaults(Notification.DEFAULT_ALL)
        .setContentIntent(PendingIntent.getActivity(this,2,open,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT)).build();
      try { androidx.core.app.NotificationManagerCompat.from(this).notify(("convoy-alert:"+group+":"+id).hashCode(),notification); }
      catch(SecurityException denied) { /* notificações desativadas */ }
    }
  }
  private void revoke() { if(convoyId!=null && !convoyId.isEmpty()) { String group=convoyId,targetOrigin=origin,targetCookie=cookie; JSObject data=new JSObject();data.put("enabled",false);data.put("locationToken",locationToken);String body=data.toString();io.execute(() -> send(group,body,targetOrigin,targetCookie)); } }
  /** Azimute magnético corrigido para o norte verdadeiro com a última posição válida. */
  @Override public void onSensorChanged(SensorEvent event) {
    if(event.sensor.getType()!=Sensor.TYPE_ROTATION_VECTOR)return;
    float[] matrix=new float[9],angles=new float[3];
    SensorManager.getRotationMatrixFromVector(matrix,event.values);
    SensorManager.getOrientation(matrix,angles);
    double heading=(Math.toDegrees(angles[0])+declinationDegrees+360)%360;
    if(Double.isFinite(heading))deviceHeadingDegrees=heading;
  }
  @Override public void onAccuracyChanged(Sensor sensor,int accuracy) {}
  @Override public void onProviderDisabled(String provider) { if(LocationManager.GPS_PROVIDER.equals(provider)) { previous=null; lastPosition=null; } }
  @Override public void onTaskRemoved(Intent rootIntent) { stopForUser();super.onTaskRemoved(rootIntent); }
  @Override public void onProviderEnabled(String provider) {}
  @Override public void onStatusChanged(String provider,int status,Bundle extras) {}
  @Override public void onDestroy() { running=false; activeTripId=""; activeConvoyId=""; lastPosition=null; deviceHeadingDegrees=Double.NaN; if(manager!=null) manager.removeUpdates(this); if(sensors!=null)sensors.unregisterListener(this); persist(); revoke(); io.shutdown(); super.onDestroy(); }
}

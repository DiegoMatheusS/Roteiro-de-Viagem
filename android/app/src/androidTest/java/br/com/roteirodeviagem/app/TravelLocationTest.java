package br.com.roteirodeviagem.app;
import static org.junit.Assert.*;
import android.Manifest;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.app.NotificationManager;
import android.app.Notification;
import android.location.Location;
import android.location.LocationManager;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import androidx.core.content.ContextCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.GrantPermissionRule;
import androidx.test.uiautomator.UiDevice;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.tls.HeldCertificate;
import okhttp3.tls.HandshakeCertificates;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocketFactory;
import org.json.JSONObject;
import org.junit.*;
import org.junit.runner.RunWith;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
@RunWith(AndroidJUnit4.class)
public class TravelLocationTest {
 @Rule public GrantPermissionRule permissions=GrantPermissionRule.grant(Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.POST_NOTIFICATIONS);
 private Context context;private LocationManager manager;private ActivityScenario<MainActivity> activity;private UiDevice device;
 interface Check {boolean ok() throws Exception;}
 private void await(Check check) throws Exception {await("O estado esperado",check);}
 private void await(String description,Check check) throws Exception {await(description,check,15000);}
 private void await(String description,Check check,long timeout) throws Exception {long until=SystemClock.elapsedRealtime()+timeout;while(SystemClock.elapsedRealtime()<until){if(check.ok())return;SystemClock.sleep(200);}assertTrue(description+" não chegou em "+timeout/1000+" segundos. GPS: "+gpsState(),check.ok());}
 private String gpsState(){return "locationEnabled="+manager.isLocationEnabled()+", providerEnabled="+manager.isProviderEnabled(LocationManager.GPS_PROVIDER)+", running="+TravelLocationService.running+", trip="+TravelLocationService.activeTripId+", convoy="+TravelLocationService.activeConvoyId+", position="+TravelLocationService.lastPosition;}
 @Before public void prepare() throws Exception {
  context=InstrumentationRegistry.getInstrumentation().getTargetContext();device=UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
  device.wakeUp();device.executeShellCommand("wm dismiss-keyguard");device.executeShellCommand("appops set "+context.getPackageName()+" android:mock_location allow");
  context.getSharedPreferences("travel-gps",0).edit().clear().commit();
  manager=(LocationManager)context.getSystemService(Context.LOCATION_SERVICE);
  // Enabling a mock provider does not turn on the emulator's global location setting.
  device.executeShellCommand("cmd location set-location-enabled true");
  manager.addTestProvider(LocationManager.GPS_PROVIDER,false,false,false,false,true,true,true,1,1);manager.setTestProviderEnabled(LocationManager.GPS_PROVIDER,true);
  await("A localização e o provedor de teste habilitados",()->manager.isLocationEnabled()&&manager.isProviderEnabled(LocationManager.GPS_PROVIDER));
 }
 private String js(String expression) throws Exception {
  AtomicReference<String> value=new AtomicReference<>();java.util.concurrent.CountDownLatch callback=new java.util.concurrent.CountDownLatch(1);
  activity.onActivity(a->a.getBridge().getWebView().evaluateJavascript(expression,result->{value.set(result);callback.countDown();}));
  assertTrue("O WebView deve responder à ponte nativa em até 60 segundos",callback.await(60,TimeUnit.SECONDS));return value.get();
 }
 private void start(String action,String tripId,String origin,String token){activity.onActivity(a->{Intent intent=new Intent(a,TravelLocationService.class).setAction(action).putExtra("tripId",tripId).putExtra("distanceKm",5.0).putExtra("convoyId","native-fixture").putExtra("origin",origin).putExtra("cookie","rdv_session=instrumentation-fixture").putExtra("locationToken",token);ContextCompat.startForegroundService(a,intent);});}
 private void position(double lat,double lng){position(lat,lng,Float.NaN,Float.NaN);}
 private void position(double lat,double lng,float speed,float bearing) {
  Location point=new Location(LocationManager.GPS_PROVIDER);
  point.setLatitude(lat);point.setLongitude(lng);point.setAccuracy(3);
  if(Float.isFinite(speed))point.setSpeed(speed);
  if(Float.isFinite(bearing))point.setBearing(bearing);
  point.setTime(System.currentTimeMillis());
  point.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
  manager.setTestProviderLocation(LocationManager.GPS_PROVIDER,point);
 }
 private void observedPosition(double lat,double lng) throws Exception {
  // Feed the Android provider until its asynchronous listener receives this fix.
  // Never call the service's callback directly: this must exercise Android delivery.
  long[] lastInjection={0};
  await("A posição GPS "+lat+","+lng,()->{
   if(SystemClock.elapsedRealtime()-lastInjection[0]>=1000){position(lat,lng);lastInjection[0]=SystemClock.elapsedRealtime();}
   com.getcapacitor.JSObject point=TravelLocationService.lastPosition;
   return point!=null&&Math.abs(point.getJSONArray("coords").getDouble(0)-lat)<0.000001&&Math.abs(point.getJSONArray("coords").getDouble(1)-lng)<0.000001;
  });
 }
 @After public void finish() throws Exception {device.wakeUp();device.executeShellCommand("wm dismiss-keyguard");context.stopService(new Intent(context,TravelLocationService.class));await(()->!TravelLocationService.running);if(activity!=null)activity.close();try{manager.removeTestProvider(LocationManager.GPS_PROVIDER);}catch(Exception ignored){}}
 @Test public void gpsAndConvoyContinueWithScreenOffAndNotificationStopsBoth() throws Exception {
  // Only this integration test needs an activity. Permission and intent tests are native.
  activity=ActivityScenario.launch(MainActivity.class);
  // O acesso à conta agora fica na aba Perfil; a home apresenta o planejamento RUAVO.
  await("A interface e a ponte nativa do aplicativo",()->Boolean.parseBoolean(js("!!window.Capacitor && !!window.Capacitor.Plugins && document.querySelector('[aria-label=\"Início do RUAVO\"]') != null && document.body.innerText.includes('Rota com origem e destino')")),60000);
  // The HTTPS server, certificate and session below exist only inside this instrumentation test.
  HeldCertificate cert=new HeldCertificate.Builder().commonName("127.0.0.1").addSubjectAlternativeName("127.0.0.1").addSubjectAlternativeName("localhost").build();
  HandshakeCertificates serverTls=new HandshakeCertificates.Builder().heldCertificate(cert).build(),clientTls=new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
  SSLSocketFactory previous=HttpsURLConnection.getDefaultSSLSocketFactory();MockWebServer server=new MockWebServer();server.useHttps(serverTls.sslSocketFactory(),false);
  server.setDispatcher(new Dispatcher(){@Override public MockResponse dispatch(RecordedRequest request){return new MockResponse().setResponseCode(200).setBody("{}");}});
  server.start();HttpsURLConnection.setDefaultSSLSocketFactory(clientTls.sslSocketFactory());
  String trip="fixture-account:screen-off-trip",token="native-fixture-token";
  try {
   start("TRIP",trip,"",token);await(()->TravelLocationService.running&&trip.equals(TravelLocationService.activeTripId));
   start("CONVOY",trip,server.url("/").toString().replaceAll("/+$",""),token);await(()->"native-fixture".equals(TravelLocationService.activeConvoyId));
   observedPosition(-23.55,-46.63);
   RecordedRequest first=server.takeRequest(15,TimeUnit.SECONDS);assertNotNull("O primeiro envio HTTPS do Comboio deve chegar",first);assertEquals("instrumentation-fixture",first.getHeader("Cookie").split("=")[1]);assertEquals(token,new JSONObject(first.getBody().readUtf8()).getString("locationToken"));
   device.pressHome();device.sleep();assertFalse("A tela do emulador deve estar apagada",device.isScreenOn());SystemClock.sleep(5500);
   observedPosition(-23.5496,-46.63);RecordedRequest second=server.takeRequest(15,TimeUnit.SECONDS);assertNotNull("O GPS deve continuar enviando com a tela apagada",second);
   JSONObject secondBody=new JSONObject(second.getBody().readUtf8());assertTrue(secondBody.getBoolean("enabled"));assertEquals(-23.5496,secondBody.getJSONArray("coords").getDouble(0),0.000001);
   double distance=Double.longBitsToDouble(context.getSharedPreferences("travel-gps",0).getLong("distance",0));assertTrue("A distância observada deve ser preservada",distance>5.02);
   NotificationManager notifications=(NotificationManager)context.getSystemService(Context.NOTIFICATION_SERVICE);Notification gps=null;for(android.service.notification.StatusBarNotification item:notifications.getActiveNotifications())if(item.getId()==41)gps=item.getNotification();assertNotNull("A notificação do GPS deve estar disponível",gps);assertTrue("A notificação deve oferecer Parar GPS",gps.actions.length>0);
   gps.actions[0].actionIntent.send();await(()->!TravelLocationService.running);assertEquals(trip,context.getSharedPreferences("travel-gps",0).getString("stoppedTripId",""));assertEquals(token,context.getSharedPreferences("travel-gps",0).getString("stoppedLocationToken",""));
   RecordedRequest revoke=server.takeRequest(15,TimeUnit.SECONDS);assertNotNull("A revogação do compartilhamento deve chegar ao servidor",revoke);JSONObject revoked=new JSONObject(revoke.getBody().readUtf8());assertFalse(revoked.getBoolean("enabled"));assertEquals(token,revoked.getString("locationToken"));
   device.wakeUp();device.executeShellCommand("wm dismiss-keyguard");device.executeShellCommand("am start -n "+context.getPackageName()+"/br.com.roteirodeviagem.app.MainActivity");activity.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
   js("window.__gpsResult='';window.Capacitor.Plugins.TravelNative.startTracking({tripId:'"+trip+"',distanceKm:5}).then(()=>window.__gpsResult='started').catch(e=>window.__gpsResult=e.message);true");
   await(()->js("window.__gpsResult").contains("interrompido"));assertFalse(TravelLocationService.running);
   js("window.Capacitor.Plugins.TravelNative.startTracking({tripId:'"+trip+"',distanceKm:5,resume:true});true");await(()->TravelLocationService.running&&trip.equals(TravelLocationService.activeTripId));
  }finally{context.stopService(new Intent(context,TravelLocationService.class));await(()->!TravelLocationService.running);server.shutdown();HttpsURLConnection.setDefaultSSLSocketFactory(previous);}
 }
 @Test public void closingActivityStopsGpsAndPreservesTheTripForAnExplicitResume() throws Exception {
  activity=ActivityScenario.launch(MainActivity.class);
  await("A home antes de iniciar o teste de fechamento",()->Boolean.parseBoolean(js("document.querySelector('[aria-label=\"Início do RUAVO\"]') != null")),60000);
  String trip="fixture-account:closed-app-trip";
  start("TRIP",trip,"","");
  await(()->TravelLocationService.running&&trip.equals(TravelLocationService.activeTripId));
  activity.close();activity=null;
  await("Fechar o aplicativo deve liberar o GPS",()->!TravelLocationService.running&&TravelLocationService.activeTripId.isEmpty());
  android.content.SharedPreferences pref=context.getSharedPreferences("travel-gps",0);
  assertEquals(trip,pref.getString("tripId",""));assertEquals(trip,pref.getString("stoppedTripId",""));
  assertTrue(Double.longBitsToDouble(pref.getLong("distance",0))>=5.0);
  NotificationManager notifications=(NotificationManager)context.getSystemService(Context.NOTIFICATION_SERVICE);
  await("A notificação GPS deve desaparecer",()->{for(android.service.notification.StatusBarNotification item:notifications.getActiveNotifications())if(item.getId()==41)return false;return true;});
 }
 @Test public void nativeGpsRejectsStaleOrFutureFixesWithoutStoppingTracking() {
  long now=System.currentTimeMillis();
  assertTrue(TravelLocationService.isFreshGpsFix(now,now));
  assertTrue(TravelLocationService.isFreshGpsFix(now,now-6000));
  assertFalse("Uma leitura com mais de 6 segundos nao pode mover o usuario nem enviar comboio",
    TravelLocationService.isFreshGpsFix(now,now-6001));
  assertTrue("Pequena diferenca de relogio deve ser tolerada",TravelLocationService.isFreshGpsFix(now,now+5000));
  assertFalse(TravelLocationService.isFreshGpsFix(now,now+5001));
  assertFalse(TravelLocationService.isFreshGpsFix(now,0));
 }
 /** Dispatch real Android MotionEvents through the WebView. JS clicks and
  * desktop mouse drags cannot verify the phone's pan/pinch input path. */
 private void touch(long downTime,int action,float[][] points) {
  MotionEvent.PointerProperties[] properties=new MotionEvent.PointerProperties[points.length];
  MotionEvent.PointerCoords[] coordinates=new MotionEvent.PointerCoords[points.length];
  for(int i=0;i<points.length;i++){
   properties[i]=new MotionEvent.PointerProperties();properties[i].id=i;properties[i].toolType=MotionEvent.TOOL_TYPE_FINGER;
   coordinates[i]=new MotionEvent.PointerCoords();coordinates[i].x=points[i][0];coordinates[i].y=points[i][1];coordinates[i].pressure=1;coordinates[i].size=1;
  }
  MotionEvent event=MotionEvent.obtain(downTime,SystemClock.uptimeMillis(),action,points.length,properties,coordinates,0,0,1,1,0,0,InputDevice.SOURCE_TOUCHSCREEN,0);
  try{InstrumentationRegistry.getInstrumentation().sendPointerSync(event);}finally{event.recycle();}
 }
 private float[] arrowOnScreen() throws Exception {
  JSONObject point=new JSONObject(js("(()=>{const r=document.querySelector('.user-live-marker').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:innerWidth};})()"));
  float[] result=new float[2];activity.onActivity(a->{android.webkit.WebView web=a.getBridge().getWebView();int[] offset=new int[2];web.getLocationOnScreen(offset);float scale=(float)(web.getWidth()/point.optDouble("width"));result[0]=offset[0]+(float)point.optDouble("x")*scale;result[1]=offset[1]+(float)point.optDouble("y")*scale;});return result;
 }
 private double navigationZoom() throws Exception {return Double.parseDouble(js("Number(document.querySelector('[data-map-engine]').dataset.mapZoom)"));}
 private void replayNavigationFix(double lat,double lng,float reportedBearing,int expectedBearing) throws Exception {
  long[] lastInjection={0};
  await("O mapa acompanha o GPS em "+lat+","+lng+" com rumo "+expectedBearing,()->{
   if(SystemClock.elapsedRealtime()-lastInjection[0]>=1000){
    position(lat,lng,10,reportedBearing);
    lastInjection[0]=SystemClock.elapsedRealtime();
   }
   return Boolean.parseBoolean(js("(()=>{const map=document.querySelector('[data-map-engine]');if(!map?.dataset.mapCenter)return false;"
    +"const [lat,lng]=JSON.parse(map.dataset.mapCenter);"
    +"const arrow=document.querySelector('.user-live-marker svg')?.style.transform;"
    +"const bearing=Number(arrow?.slice(7,-4));"
    +"return Math.abs(lat-("+lat+"))<0.000002 && Math.abs(lng-("+lng+"))<0.000002 "
    +"&& Math.abs(Number(map.dataset.mapBearing)-"+expectedBearing+")<1 && Math.abs(bearing-"+expectedBearing+")<1;})()"));
  });
 }
 @Test public void navigationAcceptsPanAndBothPinchDirectionsOnTheGpsArrow() throws Exception {
  activity=ActivityScenario.launch(MainActivity.class);
  await("A home do aplicativo",()->Boolean.parseBoolean(js("document.querySelector('[aria-label=\"Início do RUAVO\"]') != null")),60000);
  // Seed only this guest fixture and mock the base style; the real app,
  // native GPS service, map renderer and Android touch dispatch stay active.
  js("(()=>{const original=window.fetch;window.fetch=(input,init)=>{const url=typeof input==='string'?input:input.url;if(url&&url.includes('tiles.openfreemap.org/'))return Promise.resolve(new Response(JSON.stringify({version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#eaf0ef'}}]}),{headers:{'Content-Type':'application/json'}}));return original(input,init);};window.__navigationGesturePrevious={active:localStorage.getItem('rdv_private_v2_guest_active_trip'),trips:localStorage.getItem('rdv_private_v2_guest_trips')};const trip={id:'native-touch-fixture',title:'Teste de gestos',originName:'Origem',originCoords:[-23.55,-46.63],destinationName:'Destino',destinationCoords:[-23.5496,-46.6285],modality:'rapida',returnModality:'auto',isCircular:false,distanceKm:2,durationMinutes:5,drivingMinutes:5,vehicleId:'role-guest-navigation',routePath:[[-23.55,-46.63],[-23.5496,-46.63],[-23.5496,-46.6285]],routeSteps:[],routingSource:'OSRM',stops:[],weatherPoints:[],hasRainRisk:false,peopleCount:1,vehicleGroupType:'single_vehicle',groupVehiclesCount:1,participants:[],splitExpenses:false,foodCostPerPerson:0,fuelPricePerLiter:0,estimatedFuelLiters:0,estimatedFuelCost:0,knownTollsCost:0,totalFoodCost:0,totalEstimatedCost:0,costPerPerson:0,status:'in_progress',createdAt:new Date().toISOString(),trackingDeviceId:localStorage.getItem('rdv_device_v1'),trackedDistanceKm:0};localStorage.setItem('rdv_private_v2_guest_trips',JSON.stringify([trip]));localStorage.setItem('rdv_private_v2_guest_active_trip',JSON.stringify(trip));window.dispatchEvent(new Event('rdv:remote-state'));return true;})()");
  java.util.concurrent.ScheduledExecutorService fixes=java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
  try{
   await("O botão de retomar a viagem",()->Boolean.parseBoolean(js("[...document.querySelectorAll('aside[aria-label=\"Viagem em andamento\"] button')].some(b=>b.textContent.trim()==='Retomar navegação')")));
   js("[...document.querySelectorAll('aside[aria-label=\"Viagem em andamento\"] button')].find(b=>b.textContent.trim()==='Retomar navegação').click();true");
   await("O GPS da navegação",()->TravelLocationService.running&&"guest:native-touch-fixture".equals(TravelLocationService.activeTripId));
   fixes.scheduleAtFixedRate(()->position(-23.55,-46.63),0,1000,TimeUnit.MILLISECONDS);
   await("A seta, o zoom próximo e a inclinação inicial da navegação",()->Boolean.parseBoolean(js("!!document.querySelector('.user-live-marker') && Number(document.querySelector('[data-map-engine]')?.dataset.mapZoom)===18.5 && Math.abs(Number(document.querySelector('[data-map-engine]')?.dataset.mapPitch)-55)<0.01")),30000);
   float[] p=arrowOnScreen();long down=SystemClock.uptimeMillis();
   String before=js("document.querySelector('[data-map-engine]').dataset.mapCenter");
   touch(down,MotionEvent.ACTION_DOWN,new float[][]{{p[0],p[1]}});
   for(int i=1;i<=20;i++){SystemClock.sleep(25);touch(down,MotionEvent.ACTION_MOVE,new float[][]{{p[0]+i*4,p[1]+i*2}});}
   touch(down,MotionEvent.ACTION_UP,new float[][]{{p[0]+80,p[1]+40}});
   await("Arrastar o mapa começando na seta",()->!before.equals(js("document.querySelector('[data-map-engine]').dataset.mapCenter")));
   js("document.querySelector('[aria-label=\"Centralizar mapa na minha localização\"]').click();true");SystemClock.sleep(800);
   for(boolean spread:new boolean[]{false,true}){
    p=arrowOnScreen();double beforeZoom=navigationZoom();float start=spread?60:120;down=SystemClock.uptimeMillis();
    touch(down,MotionEvent.ACTION_DOWN,new float[][]{{p[0],p[1]}});
    touch(down,MotionEvent.ACTION_POINTER_DOWN|(1<<MotionEvent.ACTION_POINTER_INDEX_SHIFT),new float[][]{{p[0],p[1]},{p[0]+start,p[1]}});
    for(int i=1;i<=20;i++){SystemClock.sleep(25);float distance=start*(spread?1+i/20f:1-i/40f);touch(down,MotionEvent.ACTION_MOVE,new float[][]{{p[0],p[1]},{p[0]+distance,p[1]}});}
    float end=start*(spread?2:.5f);
    touch(down,MotionEvent.ACTION_POINTER_UP|(1<<MotionEvent.ACTION_POINTER_INDEX_SHIFT),new float[][]{{p[0],p[1]},{p[0]+end,p[1]}});
    touch(down,MotionEvent.ACTION_UP,new float[][]{{p[0],p[1]}});
    await(spread?"Afastar os dois dedos":"Juntar os dois dedos",()->spread?navigationZoom()-beforeZoom>.65:navigationZoom()-beforeZoom<-.65);
   }
   SystemClock.sleep(900);
   js("window.__lastGpsArrow=document.querySelector('.user-live-marker');true");
   fixes.shutdownNow();
   await("A última seta permanece visível quando o sinal vence",()->Boolean.parseBoolean(js("document.querySelector('.user-live-marker')?.dataset.gpsState==='stale'")));
   assertTrue("A perda do sinal não deve desmontar a seta",Boolean.parseBoolean(js("window.__lastGpsArrow===document.querySelector('.user-live-marker')")));
   assertTrue("O serviço GPS continua ativo durante uma interrupção do sinal",TravelLocationService.running);
   assertTrue("Posição antiga não habilita centralização ao vivo",Boolean.parseBoolean(js("document.querySelector('[aria-label=\"Centralizar mapa na minha localização\"]').disabled")));
   position(-23.55,-46.63);
   await("O sinal recente atualiza a mesma seta",()->Boolean.parseBoolean(js("document.querySelector('.user-live-marker')?.dataset.gpsState==='live' && window.__lastGpsArrow===document.querySelector('.user-live-marker')")));
   js("document.querySelector('[aria-label=\"Centralizar mapa na minha localização\"]').click();true");
   await("GPS restaura o enquadramento inicial",()->Boolean.parseBoolean(js("Number(document.querySelector('[data-map-engine]')?.dataset.mapZoom)===18.5 && Math.abs(Number(document.querySelector('[data-map-engine]')?.dataset.mapPitch)-55)<0.01")));
   replayNavigationFix(-23.5498,-46.63,0,0);
   replayNavigationFix(-23.54973,-46.63,179,0);
   replayNavigationFix(-23.54964,-46.63,0,0);
   replayNavigationFix(-23.54962,-46.62996,2,0);
   replayNavigationFix(-23.5496,-46.6299,90,90);
  }finally{
   fixes.shutdownNow();js("(()=>{const old=window.__navigationGesturePrevious;if(old){for(const [key,value] of [['rdv_private_v2_guest_active_trip',old.active],['rdv_private_v2_guest_trips',old.trips]]){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}window.dispatchEvent(new Event('rdv:remote-state'));}return true;})()");
  }
 }
 @Test public void approximatePermissionDoesNotAuthorizePreciseTracking(){Context approximate=new ContextWrapper(context){@Override public int checkSelfPermission(String permission){return Manifest.permission.ACCESS_FINE_LOCATION.equals(permission)?PackageManager.PERMISSION_DENIED:PackageManager.PERMISSION_GRANTED;}};assertFalse(TravelNativePlugin.preciseLocationGranted(approximate));assertTrue(TravelNativePlugin.preciseLocationGranted(context));}
 @Test public void sosUsesDialAndComposeWithoutCallingOrSending(){assertEquals(Intent.ACTION_DIAL,ExternalActions.intentFor("tel:190").getAction());assertEquals("tel:+5511999999999",ExternalActions.intentFor("tel:+5511999999999").getDataString());assertEquals(Intent.ACTION_VIEW,ExternalActions.intentFor("https://api.whatsapp.com/send?phone=5511999999999&text=fixture").getAction());assertEquals(Intent.ACTION_SENDTO,ExternalActions.intentFor("mailto:suporte@example.com?subject=Suporte%20RUAVO").getAction());for(String invalid:new String[]{"javascript:alert(1)","file:///private","https://api.whatsapp.com.evil.example/send","tel:190;123","mailto:a@b.com?bcc=x@y.com"}){try{ExternalActions.intentFor(invalid);fail("Link não autorizado");}catch(IllegalArgumentException expected){}}}
}

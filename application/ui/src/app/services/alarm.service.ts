/**
 * Name : Vijayakumar & Prudhvi
 * Date of creation: 09-09-2020
 * E-Mail: m.vijayakumar@lnttsthales.com
 */

import { Injectable, NgZone } from '@angular/core';
import {
  HttpClient,
  HttpErrorResponse,
  HttpParams,
} from '@angular/common/http';
import { Observable, throwError, BehaviorSubject, Subject } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { isValidTrackId, isZeroTrackPush } from '../shared/track-id';
import { config } from '../../config/config';

import { webSocket } from 'rxjs/webSocket';
// const ws = webSocket(config.WS_URL);   (earlier: one connection, never reopened after the server restarted)

// Live link to the C2 server (alarms, tracks, drone telemetry). If it drops (server restart, network),
// the UI tries again every LINK_RETRY_MS and shows "LINK LOST" until it is back.
const LINK_RETRY_MS = 3000;
// The server sends {category: "link_heartbeat"} every 5 s. Once this connection has had one, 15 s with no
// message at all means the link is dead even if the socket still looks open (silent network cut).
const LINK_SILENCE_MS = 15000;

@Injectable({
  providedIn: 'root'
})
export class AlarmService {
  apiConfig = config;

  private clearedAlarmSource = new BehaviorSubject(null);
  clearedAlarmData = this.clearedAlarmSource.asObservable();

  private alarmSource = new BehaviorSubject(null);
  updatedAlarmData = this.alarmSource.asObservable();

  // Get Socket Alarms
  private socketAlarmData = new BehaviorSubject(null);
  receiveSocketAlarms = this.socketAlarmData.asObservable();

  // Get Radar Track Event
  private radarTrackEvent = new BehaviorSubject(null);
  updateRadarTrack = this.radarTrackEvent.asObservable();

  // Get Accordion Zones Data
  private accordionZones = new BehaviorSubject(null);
  getaccordionZones = this.accordionZones.asObservable();

  // Get Slew TI Data
  private slewTIEvent = new BehaviorSubject(null);
  receiveSlewTIEvent = this.slewTIEvent.asObservable();

  // Live link state: null = not tried yet, true = up, false = down (LINK LOST banner)
  private linkSource = new BehaviorSubject<boolean>(null);
  linkUp = this.linkSource.asObservable();
  // Fires each time the link comes back after being down, so screens can load what they missed
  private linkRestoredSource = new Subject<void>();
  linkRestored = this.linkRestoredSource.asObservable();

  private pushSource = new Subject<any>();
  private linkStarted = false;
  private linkWasDown = false;
  private linkRetryTimer: any = null;

  constructor(private http: HttpClient, private _zone: NgZone) { }

  // Get SSE Events
  // getServerPushData(): Observable<any> {
  //   return new Observable<string>((observer) => {
  //     const that = this;
  //     ws.asObservable().subscribe((data: string) => {
  //       that._zone.run(() => { observer.next(data); });
  //     });
  //   });
  // }   (earlier: when the socket closed, the subscription ended and nothing reopened it)
  getServerPushData(): Observable<any> {
    return new Observable<any>((observer) => {
      this.startLiveLink();
      const sub = this.pushSource.subscribe((data) => observer.next(data));
      return () => sub.unsubscribe();
    });
  }

  // One WebSocket for the whole UI, shared by every screen; reopened every LINK_RETRY_MS while down.
  private startLiveLink(): void {
    if (this.linkStarted) return;
    this.linkStarted = true;
    this.connectLiveLink();
  }

  private connectLiveLink(): void {
    this.linkRetryTimer = null;
    let closed = false;
    const onDown = () => {
      if (closed) return;
      closed = true;
      this._zone.run(() => {
        if (this.linkSource.value !== false) console.warn("[LINK] live link to the C2 server lost - retrying every " + LINK_RETRY_MS / 1000 + " s");
        this.linkWasDown = true;
        this.linkSource.next(false);
      });
      if (!this.linkRetryTimer) this.linkRetryTimer = setTimeout(() => this.connectLiveLink(), LINK_RETRY_MS);
    };
    let lastMsgAt = Date.now();
    let opened = false;
    let hasHeartbeat = false;
    let watchdog: any = null;
    let sub: any = null;
    const down = () => {
      if (watchdog) clearInterval(watchdog);
      watchdog = null;
      onDown();
      if (sub) sub.unsubscribe();   // closes the socket if it is still open
    };
    const sock = webSocket<any>({
      url: config.WS_URL,
      openObserver: {
        next: () => this._zone.run(() => {
          opened = true;
          lastMsgAt = Date.now();
          const restored = this.linkWasDown;
          this.linkWasDown = false;
          this.linkSource.next(true);
          if (restored) {
            console.log("[LINK] live link to the C2 server is back");
            this.linkRestoredSource.next();
          }
        }),
      },
    });
    sub = sock.subscribe({
      next: (data) => {
        lastMsgAt = Date.now();
        if (data && data.category === "link_heartbeat") { hasHeartbeat = true; return; }   // not for the screens
        this._zone.run(() => this.pushSource.next(data));
      },
      error: () => down(),
      complete: () => down(),
    });
    // outside Angular's zone, so the check does not trigger change detection every 2 s
    this._zone.runOutsideAngular(() => {
      const startedAt = Date.now();
      watchdog = setInterval(() => {
        // a connect that hangs (server unreachable, packets dropped) is given up after 10 s
        if (!opened && !closed && Date.now() - startedAt > 10000) { down(); return; }
        if (hasHeartbeat && !closed && Date.now() - lastMsgAt > LINK_SILENCE_MS) {
          console.warn("[LINK] no message from the C2 server for " + LINK_SILENCE_MS / 1000 + " s");
          down();
        }
      }, 2000);
    });
  }

  // Get Alarm List
  acknowledgeClearAlarms(param): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/acknowledge-clear`;
    return this.http.put(API_URL, param).pipe(catchError(this.handleError));
  }

  /** Get Alarm Details */
  getAlarmInfo(): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/alarm-info`;
    return this.http.get(API_URL).pipe(
      // alarms with track ID 0 are never listed (old rows saved before the backend rejected them)
      map((res: any) => {
        if (res && Array.isArray(res.data)) res.data = res.data.filter((a: any) => isValidTrackId(a && a.alarm_id));
        return res;
      }),
      catchError(this.handleError));
  }

  // Clear Tracks of alarms
  clearAlarmTracks(param): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/clear-intrusion-tracks`;
    return this.http.post(API_URL, param).pipe(catchError(this.handleError));
  }

  getAlarmTailInfo(): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/alarm-tail-info`;
    return this.http.get(API_URL).pipe(catchError(this.handleError));
  }

  /** Get Alarm Timeline Details */
  getAlarmTimelineInfo(query, searchParams?: any): Observable<any> {
    let param = `filterName=${query}`;
    if (searchParams) {
      param = `filterName=${query}`;

      if (searchParams.zoneId) {
        param = param + `&zone_id=${searchParams.zoneId}`;
      }
      if (searchParams.alarmId) {
        param = param + `&alarm_id=${searchParams.alarmId}`;
      }
      if (searchParams.startDate) {
        param = param + `&startDate=${searchParams.startDate}`;
      }
      if (searchParams.endDate) {
        param = param + `&endDate=${searchParams.endDate}`;
      }
    }
    const options = {
      params: new HttpParams({ fromString: param }),
    };
    console.log('options', param);
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/alarm-timeline`;
    return this.http.get(API_URL, options).pipe(catchError(this.handleError));
  }

  getNotifications(): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.notificationService}/all`;
    return this.http.get(API_URL).pipe(catchError(this.handleError));
  }

  updateNotification(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.notificationService}/change-status/${data.id}`;
    return this.http.put(API_URL, data).pipe(catchError(this.handleError));
  }

  // Publish Clear Alarm Data
  publishClearedAlarms(data: any): any {
    this.clearedAlarmSource.next(data);
  }

  // Publish Alarm Data
  publishUpdatedAlarmData(data: any): any {
    this.alarmSource.next(data);
  }

  // Publish Radar Data
  publishRadarTrackData(data: any): any {
    this.radarTrackEvent.next(data);
  }

  // Publish Alarm Data
  publishAlarmSocketData(data): any {
    if (data && isZeroTrackPush({ category: "alarm", ...data })) return; // track ID 0: never shown
    this.socketAlarmData.next(data);
  }

  // Publish Alarm Data
  publishAccordionData(data): any {
    this.accordionZones.next(data);
  }

  // Assign UAV / Return Home buttons on an alarm card. The map handles them with the same code as the
  // UAV Controls panel (DEMO drone, messages on success / failure). Plain Subject: an old click is never replayed.
  private uavCommandEvent = new Subject<any>();
  receiveUavCommand = this.uavCommandEvent.asObservable();
  publishUavCommand(cmd: any): void {
    this.uavCommandEvent.next(cmd);
  }

  // Which alarm / track the UAV was sent to ({track_id, alarm_id, alarm_no, zone_id, at}), null after Return Home.
  // The map sets it when the drone accepts the command; the alarm list highlights that card.
  private uavMissionSource = new BehaviorSubject<any>(null);
  receiveUavMission = this.uavMissionSource.asObservable();
  publishUavMission(m: any): void {
    this.uavMissionSource.next(m);
  }

  // Radar re-used a track id for a new target: the old alarm card now has key "<id>@<start time>"
  private alarmArchivedEvent = new Subject<any>();
  receiveAlarmArchived = this.alarmArchivedEvent.asObservable();
  publishAlarmArchived(msg: any): void {
    this.alarmArchivedEvent.next(msg);
  }

  // Publish Slew TI Data
  publishSlewTIData(data): any {
    this.slewTIEvent.next(data);
  }

  // Dom Content for Alarm
  // alarmDomContent(icon, alarmId, element): any {

  //   return {
  //     unAcknowledged: `
  //         <div>
  //         <span class="ca-alarm-id">
  //           Alarm ID: ${alarmId} 
  //         </span>
  //         <img class="blinking red" style="height: 25px" src="./assets/sensor-icons/`+ icon + `.svg" id="${e(element.location.coordinates.toString())}-${e(alarmId)}" alt="Confirmatory Alarm-${e(element.zone_id)}" cat="${e(element.object_identified)}"/>
  //         </div>
  //     `,
  //     acknowledged: `
  //       <div>
  //       <span class="ca-alarm-id ca-ack-alarm-id">
  //         Alarm ID: ${alarmId}
  //       </span> 
  //       <img class='acknowledgedAlarm'  style="height: 25px" src="./assets/sensor-icons/` + icon + `.svg" id="${e(element.location.coordinates.toString())}-${e(alarmId)}"  alt="Confirmatory Alarm-${e(element.zone_id)}" cat="${e(element.object_identified)}"/>
  //       </div>
  //     `,
  //     earlyAlarm: `         
  //       <div>
  //       <span class="ea-alarm-id">
  //           Alarm ID: ${alarmId}
  //         </span> 
  //       <img class='acknowledgedAlarm' style="height: 25px" src="./assets/sensor-icons/` + icon + `.svg" id="${e(element.location.coordinates.toString())}-${e(alarmId)}"  alt="Early Alarm-${e(element.zone_id)}"/>
  //       </div>
  //     `,
  //     iff: `         
  //     <div>
  //     <span class="ea-alarm-id">
  //         Alarm ID: ${alarmId}
  //       </span> 
  //     <img class='acknowledgedAlarm' style="height: 25px" src="./assets/sensor-icons/` + icon + `.svg" id="${e(element.location.coordinates.toString())}-${e(alarmId)}"  alt="Early Alarm-${e(element.zone_id)}"/>
  //     </div>
  //   `,
  //   };
  // }

  // Show data as text inside HTML built by hand (stops script injection through alarm / track data)
  escapeHtml(value: any): string {
    return String(value) // same text as before for normal values (null stays "null")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Last radar range (km) seen for each track id, from the live track updates. Map labels built from
  // alarm data that has no range (alarm list from the database, acknowledge updates) use it.
  lastRangeKm: { [trackId: string]: number } = {};

  rememberRange(trackId: any, rangeKm: any): void {
    if (trackId === undefined || trackId === null) return;
    if (rangeKm === undefined || rangeKm === null || rangeKm === "" || isNaN(Number(rangeKm))) return;
    this.lastRangeKm[String(trackId)] = Number(rangeKm);
  }

  knownRange(trackId: any): any {
    const r = this.lastRangeKm[String(trackId)];
    return r === undefined ? undefined : r;
  }

  alarmDomContent(icon, alarmId, element): any {
    const e = (v: any) => this.escapeHtml(v);
    const lat = element.location?.coordinates?.[1] ?? 'N/A';
    const lon = element.location?.coordinates?.[0] ?? 'N/A';
    // let range = element.range ?? 'N/A';   (earlier: N/A whenever the alarm data itself had no range)
    let range = element.range ?? this.knownRange(alarmId) ?? this.knownRange(element.track_id ?? element.alarm_id) ?? 'N/A';
    if (range !== 'N/A' && !isNaN(Number(range))) {
      range = Math.round(Number(range) * 1000).toString();
    }
    const trackId = element.alarm_id ?? 'N/A';

    const label = (cssClass: string) => `
      <span class="${cssClass}">
        Track ID: ${e(trackId)}<br/>
        Range: ${e(range)} m<br/>
        Lat: ${e(lat)}<br/>
        Lon: ${e(lon)}
      </span>
    `;

    return {
      unAcknowledged: `
        <div>
          ${label('ca-alarm-id')}
          <img class="blinking red" style="height: 25px" src="./assets/sensor-icons/${icon}.svg"
            id="${e(element.location.coordinates.toString())}-${e(alarmId)}"
            alt="Confirmatory Alarm-${e(element.zone_id)}"
            cat="${e(element.object_identified)}"/>
        </div>
      `,
      acknowledged: `
        <div>
          ${label('ca-alarm-id ca-ack-alarm-id')}
          <img class="acknowledgedAlarm" style="height: 25px" src="./assets/sensor-icons/${icon}.svg"
            id="${e(element.location.coordinates.toString())}-${e(alarmId)}"
            alt="Confirmatory Alarm-${e(element.zone_id)}"
            cat="${e(element.object_identified)}"/>
        </div>
      `,
      earlyAlarm: `
        <div>
          ${label('ea-alarm-id')}
          <img class="acknowledgedAlarm" style="height: 25px" src="./assets/sensor-icons/${icon}.svg"
            id="${e(element.location.coordinates.toString())}-${e(alarmId)}"
            alt="Early Alarm-${e(element.zone_id)}"
            cat="${e(element.object_identified)}"/>
        </div>
      `,
      iff: `
        <div>
          ${label('ea-alarm-id')}
          <img class="acknowledgedAlarm" style="height: 25px" src="./assets/sensor-icons/${icon}.svg"
            id="${e(element.location.coordinates.toString())}-${e(alarmId)}"
            alt="Early Alarm-${e(element.zone_id)}"
            cat="${e(element.object_identified)}"/>
        </div>
      `,
    };
  }

  /** Get Call  -- unused commented by kanaka lakshmi **/
  // getApi(url): Observable<any> {
  //   const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/alarm-info`;
  //   return this.http.get(API_URL).pipe(catchError(this.handleError));
  // }

  // get zone wise info
  getZoneWiseInfo(): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.zoneService}/all`;
    return this.http.get(API_URL).pipe(catchError(this.handleError));
  }

  // get sensors details
  getSensorDetails(): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.sensorService}/all`;
    return this.http.get(API_URL).pipe(catchError(this.handleError));
  }

  // save sensors uploaded file
  saveSensorsFileUpload(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.sensorService}/upload-sensors-data`;
    return this.http.post(API_URL, data).pipe(catchError(this.handleError));
  }

  // get sensor mapped config details
  getSensorMappedConfiguration(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.sensorService}/get-sensor-mapped-config`;
    return this.http.post(API_URL, data).pipe(catchError(this.handleError));
  }

  // post sensors details
  postSensorDetails(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.sensorService}/create`;
    console.log("*************/create");

    return this.http.post(API_URL, data).pipe(catchError(this.handleError));
  }

  // update sensors details
  updateSensorDetails(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.sensorService}/update`;
    return this.http.put(API_URL, data).pipe(catchError(this.handleError));
  }

  // post sensors status
  updateSensorStatus(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.sensorService}/status-update`;
    return this.http.put(API_URL, data).pipe(catchError(this.handleError));
  }

  // Update Mode
  updateMode(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/update-auto-manual-mode`;
    return this.http.put(API_URL, { mode: data }).pipe(catchError(this.handleError));
  }

  // Get Mode Status
  getModeStatus(): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/get-auto-manual-mode`;
    return this.http.get(API_URL).pipe(catchError(this.handleError));
  }

  // Get Alarm List from zones
  getZonesAlarmList(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.alarmService}/find-zones-alarm-list`;
    return this.http.post(API_URL, data).pipe(catchError(this.handleError));
  }

  // Send Slew TI to AGU
  sendSlewTIToAGU(data): Observable<any> {
    const API_URL = `${this.apiConfig.serverApiUrl.webadapter}/send-slew-to-agu`;
    return this.http.post(API_URL, data).pipe(catchError(this.handleError));
  }

  // Handle Errors
  handleError(error: HttpErrorResponse): any {
    let errorMessage = '';
    if (error.error instanceof ErrorEvent) {
      errorMessage = error.error.message;
    } else {
      errorMessage = `Error Code: ${error.status}\nMessage: ${error.message}`;
    }
    console.log(errorMessage);
    return throwError(errorMessage);
  }
}


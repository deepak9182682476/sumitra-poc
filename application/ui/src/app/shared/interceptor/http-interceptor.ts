import { HttpInterceptor, HttpHandler, HttpEvent, HttpRequest, HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable, throwError, TimeoutError } from 'rxjs';
import { catchError, timeout } from 'rxjs/operators';
import { CommonService } from 'src/app/services/common.service';
import { server_info } from 'src/config/config';

@Injectable()
export class HttpInterceptorService implements HttpInterceptor {
    constructor(public commonService: CommonService) { }
    intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        // All HTTP requests are going to go through this method
        const userInfo = this.commonService.getLocalStorage('userInfo');
        if (userInfo) {
            const getConvertedData = this.commonService.decrypt('123456$#@$^@1ERF', userInfo);
            const userData = JSON.parse(getConvertedData);
            req = req.clone({
                headers: req.headers.set('Auth-Token', userData.authToken)
            });
        }
        // Drone integrator API (:7999): "Authorization: Bearer <API_AUTH_TOKEN>" when a token is set in config.ts
        // (earlier: token on the drone API only)
        // const droneApi = String((server_info as any).DRONE_API || '');
        // const droneToken = String((server_info as any).DRONE_API_TOKEN || '');
        // if (droneToken && droneApi && req.url.startsWith(droneApi)) {
        //     req = req.clone({ headers: req.headers.set('Authorization', 'Bearer ' + droneToken) });
        // }

        // Integrator APIs: camera (:8000) and drone (:7999). Guide v3.1 §2, review M3 / M4.
        const cfg: any = server_info;
        const cameraApi = String(cfg.CAMERA_API || '');
        const droneApi = String(cfg.DRONE_API || '');
        const isIntegrator = (cameraApi && req.url.startsWith(cameraApi)) || (droneApi && req.url.startsWith(droneApi));
        if (!isIntegrator) { return next.handle(req); }

        // M3: Bearer token on BOTH services when the site switches auth on ('' = auth off)
        const token = String(cfg.INTEGRATOR_API_TOKEN || cfg.DRONE_API_TOKEN || '');
        if (token) { req = req.clone({ headers: req.headers.set('Authorization', 'Bearer ' + token) }); }
        // Label our requests in the integrator's request log (switch off in config.ts if the browser blocks it)
        if (cfg.SEND_X_CLIENT !== false) { req = req.clone({ headers: req.headers.set('X-Client', 'sumitra-c2') }); }

        // M4: client timeouts - 8 s for /visual_track/* (they wait for the drone's ACK), 3 s for everything else
        // const ms = req.url.indexOf('/visual_track/') !== -1   (earlier)
        // /lrf/fire also waits: fire, ~1 s, read back and check (guide v3.5 §4.12: 1-2 s), so it gets the long timeout too
        // const ms = (req.url.indexOf('/visual_track/') !== -1 || req.url.indexOf('/lrf/fire') !== -1)
        //     ? Number(cfg.INTEGRATOR_VISUAL_TRACK_TIMEOUT_MS || 8000)
        //     : Number(cfg.INTEGRATOR_TIMEOUT_MS || 3000);   (earlier: /lrf/fire 8 s)
        // Site update 8 Dec: on site the laser can take ~3 s to answer and one fire up to ~9 s, so /lrf/fire gets 12 s
        // Z+ / Z- (9 Dec): one /zoom/step press can take up to ~3.5 s when the camera is slow to answer, so it gets 5 s
        const ms = req.url.indexOf('/lrf/fire') !== -1
            ? Number(cfg.INTEGRATOR_LRF_TIMEOUT_MS || 12000)
            : req.url.indexOf('/zoom/step') !== -1
            ? Number(cfg.INTEGRATOR_ZOOM_STEP_TIMEOUT_MS || 5000)
            : req.url.indexOf('/visual_track/') !== -1
            ? Number(cfg.INTEGRATOR_VISUAL_TRACK_TIMEOUT_MS || 8000)
            : Number(cfg.INTEGRATOR_TIMEOUT_MS || 3000);
        return next.handle(req).pipe(
            timeout(ms),
            catchError((err) => {
                if (err instanceof TimeoutError) {
                    // status 0 = not reachable: the screens already show "<server> not reachable" for it
                    return throwError(new HttpErrorResponse({
                        url: req.url, status: 0, statusText: 'Timeout',
                        error: { status: 'error', message: 'No answer within ' + (ms / 1000) + ' s (not reachable)' },
                    }));
                }
                return throwError(err);
            })
        );
    }
}

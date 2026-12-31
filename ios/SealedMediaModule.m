#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(SealedMediaModule, NSObject)

RCT_EXTERN_METHOD(takePiece:(NSDictionary *)piece
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(stretchPassphrase:(NSDictionary *)ask
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end

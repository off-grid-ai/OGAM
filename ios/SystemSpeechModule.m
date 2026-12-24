#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(SystemSpeechModule, RCTEventEmitter)

RCT_EXTERN_METHOD(voices:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(speak:(NSString *)id
                  text:(NSString *)text
                  voiceId:(nullable NSString *)voiceId
                  speed:(double)speed)

RCT_EXTERN_METHOD(stopSpeaking)

RCT_EXTERN_METHOD(canRecognize:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(transcribe:(NSString *)path
                  language:(NSString *)language
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end

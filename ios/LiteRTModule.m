#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(LiteRTModule, RCTEventEmitter)

RCT_EXTERN_METHOD(loadModel:(NSString *)modelPath
                  backend:(NSString *)backend
                  vision:(BOOL)vision
                  audio:(BOOL)audio
                  maxNumTokens:(NSInteger)maxNumTokens
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(resetConversation:(NSString *)systemPrompt
                  temperature:(double)temperature
                  topK:(NSInteger)topK
                  topP:(double)topP
                  toolsJson:(NSString *)toolsJson
                  historyJson:(NSString *)historyJson
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(useSideConversation:(BOOL)on
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sendMessage:(NSString *)text
                  imageUri:(nullable NSString *)imageUri
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sendMessageWithImages:(NSString *)text
                  imageUris:(nullable NSArray *)imageUris
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sendMessageWithAudio:(NSString *)text
                  audioUris:(nullable NSArray *)audioUris
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sendMessageWithMedia:(NSString *)text
                  imageUris:(nullable NSArray *)imageUris
                  audioUris:(nullable NSArray *)audioUris
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(respondToToolCall:(NSString *)callId
                  result:(NSString *)result)
RCT_EXTERN_METHOD(stopGeneration:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unloadModel:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(supportedMLXTypes:(NSArray<NSString *> *)types
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getActiveBackend:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getMemoryInfo:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

@end

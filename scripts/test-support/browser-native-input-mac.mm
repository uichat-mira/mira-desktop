#import <Cocoa/Cocoa.h>
#include <node_api.h>
#include <initializer_list>

static napi_value dispatch(napi_env env,napi_callback_info info){
  size_t argc=3; napi_value args[3]; napi_get_cb_info(env,info,&argc,args,nullptr,nullptr);
  if(argc!=3){napi_throw_error(env,nullptr,"title,x,y required");return nullptr;}
  char title[256]; size_t length; double x,y;
  napi_get_value_string_utf8(env,args[0],title,sizeof(title),&length);
  napi_get_value_double(env,args[1],&x);napi_get_value_double(env,args[2],&y);
  NSWindow* target=nil;
  for(NSWindow* w in NSApp.windows) if([w.title isEqualToString:[NSString stringWithUTF8String:title]]){target=w;break;}
  if(!target){napi_throw_error(env,nullptr,"test window missing");return nullptr;}
  NSPoint point=NSMakePoint(x,target.contentView.bounds.size.height-y);
  NSView* hit=[target.contentView hitTest:point];
  for(NSEventType kind : {NSEventTypeLeftMouseDown,NSEventTypeLeftMouseUp}){
    NSEvent* e=[NSEvent mouseEventWithType:kind location:point modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:target.windowNumber context:nil eventNumber:0 clickCount:1 pressure:kind==NSEventTypeLeftMouseDown?1:0];
    [target sendEvent:e];
  }
  napi_value result; const char* name=hit?NSStringFromClass(hit.class).UTF8String:"none"; napi_create_string_utf8(env,name,NAPI_AUTO_LENGTH,&result);return result;
}
static napi_value init(napi_env env,napi_value exports){napi_value fn;napi_create_function(env,"dispatch",NAPI_AUTO_LENGTH,dispatch,nullptr,&fn);napi_set_named_property(env,exports,"dispatch",fn);return exports;}
NAPI_MODULE(NODE_GYP_MODULE_NAME,init)

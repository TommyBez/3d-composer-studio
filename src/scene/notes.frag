varying vec3 N;
varying vec3 viewDir;
varying vec3 color;
varying vec3 worldPos;
void main(){
  vec3 normal=normalize(N);
  vec3 V=normalize(viewDir);
  vec3 light=normalize(vec3(-.21, .92,.49));
  float shade=dot(normal,light)*.5+.5;
  float fresnel=pow(max(0.,1.-abs(dot(V,normal))),3.);
  float shine=pow(max(0.,dot(normal,normalize(light+V))),28.);
  float glint=pow(max(0.,dot(normal,normalize(vec3(.83,.37,.14)+V))),37.);
  float reflection=pow(max(0.,dot(normal,normalize(vec3(-.64,.19,.59)+V))),19.);
  vec3 tint=mix(vec3(.45,.32,.56),vec3(1.06,.99,1.),shade);
  vec3 base=color*tint+vec3(.038,.012,.082);
  base+=vec3(.087,.071,.104)*smoothstep(.21,.52,worldPos.y);
  base+=vec3(.67,.94,1.)*fresnel*.34;
  base+=vec3(1.,.96,.79)*(shine*.81+glint*.43)+vec3(.76,.68,1.)*reflection*.42;
  base+=.14*pow(abs(worldPos.z)*2.,9.)*color;
  base=mix(base,vec3(1.,.65,.91),.49*smoothstep(29.,145.,viewDir.z));
  // Shoulder only the highlights so the edges of the keys keep their tint.
  vec3 over=max(vec3(0.),base-.83);
  base+=over/(1.+over*5.2)-over;
  gl_FragColor=vec4(base,1.);
}

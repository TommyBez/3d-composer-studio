layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 place;
layout(location=3) in vec3 tint;
layout(location=4) in mat3 axes;
out vec3 N;
out vec3 viewDir;
out vec3 color;
out vec3 worldPos;
void main(){
  vec3 v=axes*position+place;
  N=normalize(axes*(normal/vec3(dot(axes[0],axes[0]),dot(axes[1],axes[1]),dot(axes[2],axes[2]))));
  viewDir=-v;
  color=tint;
  worldPos=position;
  gl_Position=project(v);
}

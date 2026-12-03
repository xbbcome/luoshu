#include "shapes.h"
#include <cstdio>

void Shape::describe() const { std::printf("shape area=%f\n", area()); }

Circle::Circle(double radius) : r(radius) {}
double Circle::area() const { return 3.14159 * r * r; }

Square::Square(double s) : side(s) {}
double Square::area() const { return side * side; }

double total_area(Shape *s) { return s->area(); }
